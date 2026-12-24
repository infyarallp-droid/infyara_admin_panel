import type { ReminderTrigger } from '@moksha/shared';
import { prisma } from '../../lib/prisma.js';
import { env } from '../../lib/env.js';
import { HttpError } from '../../lib/http.js';

// The ready-made WhatsApp messages for bookings, and the one-click set-up behind
// "WhatsApp → Overview → Booking messages": create the templates in Meta (Meta must approve
// them, usually within minutes to a day), then switch on the rule that sends each one.

export interface BookingMessage {
  /** Template name in Meta (lower case, underscores). */
  name: string;
  /** What staff see when choosing a message to send by hand. */
  label: string;
  purpose: string;
  /** Template body; {{n}} are filled from `rule.params`. Meta refuses a body that starts or ends with a variable. */
  body: string;
  /** Sample values Meta asks for when reviewing the template. */
  example: string[];
  rule: { name: string; trigger: ReminderTrigger; offsetDays: number; params: string[] };
}

export const BOOKING_MESSAGES: BookingMessage[] = [
  {
    name: 'booking_confirmed',
    label: 'Booking confirmation (class, time, start date, where)',
    purpose: 'As soon as a booking is paid (and when staff enrol someone at the desk)',
    body:
      'Hi {{1}}, your place is confirmed for {{2}}.\n\nClass time: {{3}}\nStarts: {{4}}\nWhere: {{5}}\n\n' +
      'Your receipt and signed form are in your Moksha Wellness account. See you on the mat!',
    example: ['Asha', 'Hatha Yoga (1 Month)', 'Mon, Wed, Fri · 7–8 am', 'Mon, 5 Jan 2027', 'Moksha Wellness, 12 Lake Road, Bengaluru'],
    rule: {
      name: 'Booking confirmation',
      trigger: 'ENROLLMENT_CREATED',
      offsetDays: 0,
      params: ['{first_name}', '{course}', '{class_time}', '{start_date}', '{where}'],
    },
  },
  {
    name: 'class_starts_soon',
    label: 'Class reminder (starts on…, time, where)',
    purpose: 'The day before the first class',
    body: 'Hi {{1}}, a reminder that your {{2}} starts on {{3}}.\n\nClass time: {{4}}\nWhere: {{5}}\n\nSee you on the mat!',
    example: ['Asha', 'Hatha Yoga (1 Month)', 'Mon, 5 Jan 2027', 'Mon, Wed, Fri · 7–8 am', 'Moksha Wellness, 12 Lake Road, Bengaluru'],
    rule: {
      name: 'First class reminder (1 day before)',
      trigger: 'ENROLLMENT_START',
      offsetDays: 1,
      params: ['{first_name}', '{course}', '{start_date}', '{class_time}', '{where}'],
    },
  },
  {
    name: 'payment_thank_you',
    label: 'Payment thank-you',
    purpose: 'When a payment is received (online or at the desk)',
    body: 'Hi {{1}}, we received Rs. {{2}} for invoice {{3}}. Thank you!',
    example: ['Asha', '2,500.00', 'INV-2027-0001'],
    rule: { name: 'Payment received', trigger: 'PAYMENT_RECEIVED', offsetDays: 0, params: ['{first_name}', '{amount}', '{invoice_no}'] },
  },
  {
    name: 'balance_due_soon',
    label: 'Balance due reminder',
    purpose: '3 days before an unpaid balance is due (e.g. the rest after a teacher-training deposit)',
    body: 'Hi {{1}}, a reminder that Rs. {{2}} is due on {{3}} for invoice {{4}}. You can pay online from your Moksha Wellness account.',
    example: ['Asha', '40,000.00', 'Mon, 5 Jan 2027', 'INV-2027-0001'],
    rule: { name: 'Balance due (3 days before)', trigger: 'INVOICE_DUE', offsetDays: 3, params: ['{first_name}', '{balance}', '{due_date}', '{invoice_no}'] },
  },
];

const countVars = (body: string | null | undefined) => {
  const nums = [...(body ?? '').matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  return nums.length ? Math.max(...nums) : 0;
};
export { countVars };

function requireMetaAccess() {
  if (!env.WHATSAPP_BUSINESS_ACCOUNT_ID || !env.WHATSAPP_ACCESS_TOKEN) {
    throw new HttpError(409, 'Set WHATSAPP_BUSINESS_ACCOUNT_ID and WHATSAPP_ACCESS_TOKEN on the API first (docs/SETUP_WHATSAPP.md, step 8)');
  }
}

async function meta<T>(path: string, init?: { method: 'POST'; body: unknown }): Promise<T> {
  const resp = await fetch(`${env.WHATSAPP_API_BASE_URL}${path}`, {
    method: init?.method ?? 'GET',
    headers: { Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, ...(init && { 'Content-Type': 'application/json' }) },
    body: init ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await resp.json().catch(() => null)) as (T & { error?: { message?: string; error_user_msg?: string } }) | null;
  if (!resp.ok || !body) throw new HttpError(502, `Meta answered: ${body?.error?.error_user_msg ?? body?.error?.message ?? `HTTP ${resp.status}`}`);
  return body;
}

/** Copy every template (and its approval status) from Meta into the admin panel. */
export async function syncTemplatesFromMeta(): Promise<number> {
  requireMetaAccess();
  type MetaTemplate = { id: string; name: string; language: string; status: string; category: string; components?: { type: string; text?: string }[] };
  const all: MetaTemplate[] = [];
  let next: string | null = `/${env.WHATSAPP_BUSINESS_ACCOUNT_ID}/message_templates?fields=id,name,language,status,category,components&limit=100`;
  for (let page = 0; next && page < 20; page++) {
    const body: { data?: MetaTemplate[]; paging?: { next?: string } } = await meta(next);
    all.push(...(body.data ?? []));
    // Meta's "next" is a full URL; keep only the part after the API base so tests and proxies work.
    const url = body.paging?.next ? new URL(body.paging.next) : null;
    next = url ? `${url.pathname.replace(/^\/v[\d.]+/, '')}${url.search}` : null;
  }
  const now = new Date();
  for (const t of all) {
    const bodyText = t.components?.find((c) => c.type === 'BODY')?.text ?? null;
    await prisma.whatsAppTemplate.upsert({
      where: { name_language: { name: t.name, language: t.language } },
      create: { name: t.name, language: t.language, category: t.category, status: t.status, bodyText, variableCount: countVars(bodyText), metaId: t.id, lastSyncedAt: now },
      update: { category: t.category, status: t.status, bodyText, variableCount: countVars(bodyText), metaId: t.id, lastSyncedAt: now },
    });
  }
  return all.length;
}

export type BookingMessageState = 'NOT_CREATED' | 'WAITING_FOR_META' | 'REJECTED' | 'NEEDS_CHANGES' | 'ON' | 'OFF';

/** Where each ready-made message stands: template in Meta, and its rule. */
export async function bookingMessagesStatus() {
  const [templates, rules] = await Promise.all([
    prisma.whatsAppTemplate.findMany({ where: { name: { in: BOOKING_MESSAGES.map((m) => m.name) }, language: env.WHATSAPP_TEMPLATE_LANG } }),
    prisma.reminderRule.findMany({ where: { template: { name: { in: BOOKING_MESSAGES.map((m) => m.name) } } }, include: { template: true } }),
  ]);
  return BOOKING_MESSAGES.map((m) => {
    const template = templates.find((t) => t.name === m.name) ?? null;
    const rule = rules.find((r) => r.template.name === m.name && r.trigger === m.rule.trigger) ?? null;
    let state: BookingMessageState;
    if (!template) state = 'NOT_CREATED';
    else if (template.status === 'REJECTED' || template.status === 'DISABLED' || template.status === 'PAUSED') state = 'REJECTED';
    else if (template.status !== 'APPROVED') state = 'WAITING_FOR_META';
    else if (template.variableCount !== m.rule.params.length) state = 'NEEDS_CHANGES';
    else state = rule?.isEnabled ? 'ON' : 'OFF';
    return { name: m.name, purpose: m.purpose, body: m.body, state, templateStatus: template?.status ?? null, ruleId: rule?.id ?? null };
  });
}

/**
 * One click: refresh templates from Meta, submit the ready-made ones Meta does not have yet,
 * and switch on the rule for each one Meta has approved. Safe to press again at any time.
 */
export async function setUpBookingMessages(userId: string) {
  requireMetaAccess();
  await syncTemplatesFromMeta();
  const submitted: string[] = [];
  const failed: { name: string; error: string }[] = [];
  const turnedOn: string[] = [];
  const lang = env.WHATSAPP_TEMPLATE_LANG;

  for (const m of BOOKING_MESSAGES) {
    let template = await prisma.whatsAppTemplate.findUnique({ where: { name_language: { name: m.name, language: lang } } });
    if (!template) {
      try {
        const created = await meta<{ id: string; status?: string; category?: string }>(`/${env.WHATSAPP_BUSINESS_ACCOUNT_ID}/message_templates`, {
          method: 'POST',
          body: {
            name: m.name,
            language: lang,
            category: 'UTILITY',
            components: [{ type: 'BODY', text: m.body, example: { body_text: [m.example] } }],
          },
        });
        template = await prisma.whatsAppTemplate.create({
          data: {
            name: m.name,
            language: lang,
            category: created.category ?? 'UTILITY',
            status: created.status ?? 'PENDING',
            bodyText: m.body,
            variableCount: countVars(m.body),
            metaId: created.id,
            lastSyncedAt: new Date(),
          },
        });
        submitted.push(m.name);
      } catch (err) {
        failed.push({ name: m.name, error: (err as Error).message });
        continue;
      }
    }
    if (template.status !== 'APPROVED' || template.variableCount !== m.rule.params.length) continue;

    const existing = await prisma.reminderRule.findFirst({ where: { templateId: template.id, trigger: m.rule.trigger } });
    if (existing) {
      if (!existing.isEnabled) {
        await prisma.reminderRule.update({ where: { id: existing.id }, data: { isEnabled: true } });
        turnedOn.push(m.name);
      }
    } else {
      await prisma.reminderRule.create({
        data: { ...m.rule, templateId: template.id, isEnabled: true, createdById: userId },
      });
      turnedOn.push(m.name);
    }
  }
  return { submitted, turnedOn, failed, messages: await bookingMessagesStatus() };
}
