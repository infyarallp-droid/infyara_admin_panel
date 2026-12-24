import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { REMINDER_TRIGGER_VALUES, fillPlaceholders, normalizeIndianMobile } from '@moksha/shared';
import { prisma } from '../../lib/prisma.js';
import { env } from '../../lib/env.js';
import { asyncHandler, HttpError } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { today, toISODate } from '../../lib/dates.js';
import { isWhatsAppConfigured } from '../../lib/whatsappSend.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { consentMap, currentConsent, recordConsent } from '../messaging/consent.service.js';
import { deliverQueued, enqueueMessage, studentPlaceholderValues } from '../messaging/rules.service.js';
import { BOOKING_MESSAGES, bookingMessagesStatus, countVars, setUpBookingMessages, syncTemplatesFromMeta } from './bookingMessages.js';

// Admin: WhatsApp reminders — templates, consent, campaigns (send now / schedule),
// automatic rules, and the message history with delivery status.
export const whatsappAdminRouter = Router();
whatsappAdminRouter.use(requireAuth);
const manage = requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER');
whatsappAdminRouter.use(manage);

const uuid = (v: string, what = 'Record') => {
  const p = z.string().uuid().safeParse(v);
  if (!p.success) throw new HttpError(404, `${what} not found`);
  return p.data;
};

whatsappAdminRouter.get(
  '/status',
  asyncHandler(async (_req, res) => {
    const [queued, failed, optedIn, templates] = await Promise.all([
      prisma.messageLog.count({ where: { status: 'QUEUED' } }),
      prisma.messageLog.count({ where: { status: 'FAILED', updatedAt: { gte: new Date(Date.now() - 7 * 86_400_000) } } }),
      prisma.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*) AS n FROM (
          SELECT DISTINCT ON ("mobile") "state" FROM "whatsapp_consents" ORDER BY "mobile", "created_at" DESC
        ) latest WHERE "state" = 'OPTED_IN'`,
      prisma.whatsAppTemplate.count({ where: { status: 'APPROVED' } }),
    ]);
    res.json({
      ok: true,
      configured: isWhatsAppConfigured(),
      webhookSignatureConfigured: !!env.WHATSAPP_APP_SECRET,
      templateSyncConfigured: !!(env.WHATSAPP_BUSINESS_ACCOUNT_ID && env.WHATSAPP_ACCESS_TOKEN),
      consentRequired: env.WHATSAPP_REQUIRE_CONSENT,
      webhookUrl: `${env.API_PUBLIC_URL.replace(/\/+$/, '')}/webhooks/whatsapp`,
      counts: { queued, failedLast7Days: failed, optedIn: Number(optedIn[0]?.n ?? 0), approvedTemplates: templates },
    });
  }),
);

// ───────────────────────── Templates ─────────────────────────

whatsappAdminRouter.get(
  '/templates',
  asyncHandler(async (_req, res) => {
    res.json({ ok: true, templates: await prisma.whatsAppTemplate.findMany({ orderBy: [{ status: 'asc' }, { name: 'asc' }] }) });
  }),
);


// Manual entry: for templates already approved in Meta when sync is not configured.
whatsappAdminRouter.post(
  '/templates',
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        name: z.string().trim().regex(/^[a-z0-9_]+$/, 'Template names are lowercase letters, numbers and underscores').max(512),
        language: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'e.g. en or en_US').default('en'),
        category: z.enum(['UTILITY', 'MARKETING', 'AUTHENTICATION']),
        bodyText: z.string().trim().max(1024).optional(),
        status: z.enum(['APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'DISABLED']).default('APPROVED'),
      })
      .parse(req.body);
    const template = await prisma.whatsAppTemplate.upsert({
      where: { name_language: { name: input.name, language: input.language } },
      create: { ...input, variableCount: countVars(input.bodyText) },
      update: { ...input, variableCount: countVars(input.bodyText) },
    });
    await audit(prisma, { userId: req.user!.sub, action: 'WA_TEMPLATE_SAVED', entity: 'whatsapp_template', entityId: template.id });
    res.status(201).json({ ok: true, template });
  }),
);

whatsappAdminRouter.delete(
  '/templates/:id',
  asyncHandler(async (req, res) => {
    const id = uuid(req.params.id, 'Template');
    const used = await prisma.reminderRule.count({ where: { templateId: id } });
    if (used) throw new HttpError(409, 'This template is used by a reminder rule. Delete or change the rule first.');
    await prisma.messageCampaign.deleteMany({ where: { templateId: id, status: { in: ['CANCELLED'] } } });
    if (await prisma.messageCampaign.count({ where: { templateId: id } })) {
      throw new HttpError(409, 'This template has message history; it can be kept but not deleted.');
    }
    await prisma.whatsAppTemplate.delete({ where: { id } });
    res.json({ ok: true });
  }),
);

// POST /api/whatsapp/templates/sync — pull templates and their approval status from Meta.
whatsappAdminRouter.post(
  '/templates/sync',
  asyncHandler(async (req, res) => {
    const synced = await syncTemplatesFromMeta();
    await audit(prisma, { userId: req.user!.sub, action: 'WA_TEMPLATES_SYNCED', entity: 'whatsapp_template', meta: { count: synced } });
    res.json({ ok: true, synced });
  }),
);

// ───────────────────────── Booking messages (ready-made) ─────────────────────────

// GET /api/whatsapp/booking-messages — the ready-made booking messages and where each stands.
whatsappAdminRouter.get(
  '/booking-messages',
  asyncHandler(async (_req, res) => {
    res.json({
      ok: true,
      metaConfigured: !!(env.WHATSAPP_BUSINESS_ACCOUNT_ID && env.WHATSAPP_ACCESS_TOKEN),
      messages: await bookingMessagesStatus(),
    });
  }),
);

// POST /api/whatsapp/booking-messages/setup — submit the missing templates to Meta and switch on the
// rules of the approved ones. Safe to press again (e.g. after Meta approves).
whatsappAdminRouter.post(
  '/booking-messages/setup',
  asyncHandler(async (req, res) => {
    const result = await setUpBookingMessages(req.user!.sub);
    await audit(prisma, {
      userId: req.user!.sub,
      action: 'WA_BOOKING_MESSAGES_SETUP',
      entity: 'whatsapp_template',
      meta: { submitted: result.submitted, turnedOn: result.turnedOn, failed: result.failed.map((f) => f.name) },
    });
    res.json({ ok: true, ...result });
  }),
);

async function approvedTemplate(id: string, params: string[]) {
  const template = await prisma.whatsAppTemplate.findUnique({ where: { id } });
  if (!template) throw new HttpError(404, 'Template not found');
  if (template.status !== 'APPROVED') throw new HttpError(409, `Template "${template.name}" is ${template.status} — only approved templates can be sent`);
  if (params.length !== template.variableCount) {
    throw new HttpError(400, `Template "${template.name}" needs ${template.variableCount} value(s), ${params.length} given`);
  }
  return template;
}

const paramsSchema = z.array(z.string().trim().max(500)).max(20);

const MONEY_KEYS = ['balance', 'due_date', 'invoice_no', 'amount'];
const CLASS_KEYS = ['course', 'class_time', 'start_date', 'end_date', 'where'];
/** Why a student's message can't be filled in (a placeholder with no value for them), or null. */
function missingDetails(params: string[], values: Record<string, string>): string | null {
  const keys = params.flatMap((p) => [...p.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1])).filter((k) => !values[k]?.trim());
  if (!keys.length) return null;
  if (keys.some((k) => MONEY_KEYS.includes(k))) return 'Nothing is due';
  if (keys.some((k) => CLASS_KEYS.includes(k))) return 'No current class';
  return `No value for {${keys[0]}}`;
}
/** A ready-made message that doesn't fit this student: "your class starts on…" after it has started. */
function notApplicable(templateName: string, enrollment: { startDate: Date } | null): string | null {
  if (templateName === 'class_starts_soon' && enrollment && toISODate(enrollment.startDate) < today()) return 'Already started';
  return null;
}
const fillBody = (body: string | null, filled: string[]) => (body ? body.replace(/\{\{(\d+)\}\}/g, (_m, n: string) => filled[Number(n) - 1] ?? '') : null);

// ───────────────────────── Consent ─────────────────────────

// GET /api/whatsapp/consents?q= — students with their current WhatsApp opt-in state.
whatsappAdminRouter.get(
  '/consents',
  asyncHandler(async (req, res) => {
    const { q, state } = z.object({ q: z.string().trim().max(100).optional(), state: z.enum(['OPTED_IN', 'OPTED_OUT', 'NONE']).optional() }).parse(req.query);
    const students = await prisma.student.findMany({
      where: q ? { OR: [{ fullName: { contains: q, mode: 'insensitive' } }, { mobile: { contains: q } }, { studentCode: { contains: q, mode: 'insensitive' } }] } : {},
      select: { id: true, fullName: true, mobile: true, studentCode: true, status: true },
      orderBy: { fullName: 'asc' },
      take: 300,
    });
    const map = await consentMap(students.map((s) => s.mobile));
    const rows = students.map((s) => ({ ...s, consent: map.get(s.mobile) ?? null }));
    res.json({ ok: true, students: state ? rows.filter((r) => (r.consent ?? 'NONE') === state) : rows });
  }),
);

whatsappAdminRouter.get(
  '/consents/history',
  asyncHandler(async (req, res) => {
    const { mobile } = z.object({ mobile: z.string() }).parse(req.query);
    const m = normalizeIndianMobile(mobile);
    if (!m) throw new HttpError(400, 'Enter a valid mobile number');
    res.json({ ok: true, history: await prisma.whatsAppConsent.findMany({ where: { mobile: m }, orderBy: { createdAt: 'desc' } }) });
  }),
);

// POST /api/whatsapp/consents { studentIds, state, note } — staff record consent given in person / on paper.
whatsappAdminRouter.post(
  '/consents',
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        studentIds: z.array(z.string().uuid()).min(1).max(500),
        state: z.enum(['OPTED_IN', 'OPTED_OUT']),
        note: z.string().trim().min(5, 'Say how the consent was given (e.g. "signed admission form 12 Oct")').max(300),
      })
      .parse(req.body);
    const students = await prisma.student.findMany({ where: { id: { in: input.studentIds } } });
    let changed = 0;
    for (const s of students) {
      const row = await recordConsent({
        mobile: s.mobile,
        state: input.state,
        source: 'STAFF_RECORDED',
        consentText: input.note,
        studentId: s.id,
        recordedById: req.user!.sub,
      });
      if (row) changed++;
    }
    await audit(prisma, { userId: req.user!.sub, action: `WA_CONSENT_${input.state}`, entity: 'student', meta: { count: students.length, note: input.note } });
    res.json({ ok: true, changed });
  }),
);

// ───────────────────────── Campaigns: send now or schedule ─────────────────────────

whatsappAdminRouter.get(
  '/campaigns',
  asyncHandler(async (_req, res) => {
    const campaigns = await prisma.messageCampaign.findMany({ include: { template: true }, orderBy: { createdAt: 'desc' }, take: 100 });
    const ids = campaigns.map((c) => c.id);
    const counts = ids.length
      ? await prisma.messageLog.groupBy({ by: ['campaignId', 'status'], where: { campaignId: { in: ids } }, _count: true })
      : [];
    res.json({
      ok: true,
      campaigns: campaigns.map((c) => ({
        ...c,
        statusCounts: Object.fromEntries(counts.filter((x) => x.campaignId === c.id).map((x) => [x.status, x._count])),
      })),
    });
  }),
);

// POST /api/whatsapp/campaigns { name, templateId, params, studentIds, scheduledAt? }
whatsappAdminRouter.post(
  '/campaigns',
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        name: z.string().trim().min(2).max(120),
        templateId: z.string().uuid(),
        params: paramsSchema,
        studentIds: z.array(z.string().uuid()).min(1, 'Choose at least one student').max(1000),
        scheduledAt: z.string().datetime({ offset: true }).optional(),
        /** Sent from a class's student list: {course}, {class_time}, {balance}… come from that class. */
        courseId: z.string().uuid().optional(),
      })
      .parse(req.body);
    const template = await approvedTemplate(input.templateId, input.params);
    const when = input.scheduledAt ? new Date(input.scheduledAt) : new Date();
    if (when.getTime() < Date.now() - 60_000) throw new HttpError(400, 'The scheduled time is in the past');
    if (when.getTime() > Date.now() + 90 * 86_400_000) throw new HttpError(400, 'Schedule within the next 90 days');

    const students = await prisma.student.findMany({ where: { id: { in: [...new Set(input.studentIds)] } } });
    const consents = await consentMap(students.map((s) => s.mobile));
    const campaign = await prisma.messageCampaign.create({
      data: {
        name: input.name,
        templateId: template.id,
        params: input.params,
        recipientIds: students.map((s) => s.id),
        scheduledAt: when,
        status: 'QUEUED',
        createdById: req.user!.sub,
      },
    });
    let queued = 0;
    let skipped = 0;
    let incomplete = 0;
    for (const s of students) {
      // Students without opt-in are recorded as skipped and never contacted.
      if (env.WHATSAPP_REQUIRE_CONSENT && consents.get(s.mobile) !== 'OPTED_IN') {
        await prisma.messageLog.create({
          data: {
            dedupeKey: `campaign:${campaign.id}:${s.id}`,
            event: 'CAMPAIGN',
            studentId: s.id,
            templateName: template.name,
            templateId: template.id,
            campaignId: campaign.id,
            params: input.params,
            status: 'NO_CONSENT',
            error: 'No WhatsApp opt-in recorded for this number',
            triggeredBy: `MANUAL:${req.user!.sub}`,
          },
        });
        skipped++;
        continue;
      }
      const { values, enrollment } = await studentPlaceholderValues(s.id, { courseId: input.courseId });
      // e.g. a balance reminder to someone with nothing due: Meta would refuse the blank value anyway.
      const missing = missingDetails(input.params, values) ?? notApplicable(template.name, enrollment);
      if (missing) {
        await prisma.messageLog.create({
          data: {
            dedupeKey: `campaign:${campaign.id}:${s.id}`,
            event: 'CAMPAIGN',
            studentId: s.id,
            templateName: template.name,
            templateId: template.id,
            campaignId: campaign.id,
            params: input.params,
            status: 'MISSING_DETAILS',
            error: `${missing}, so this message was not sent`,
            triggeredBy: `MANUAL:${req.user!.sub}`,
          },
        });
        incomplete++;
        continue;
      }
      const log = await enqueueMessage({
        dedupeKey: `campaign:${campaign.id}:${s.id}`,
        event: 'CAMPAIGN',
        template,
        params: fillPlaceholders(input.params, values),
        studentId: s.id,
        mobile: s.mobile,
        campaignId: campaign.id,
        scheduledFor: when,
        triggeredBy: `MANUAL:${req.user!.sub}`,
      });
      if (log) queued++;
    }
    const updated = await prisma.messageCampaign.update({ where: { id: campaign.id }, data: { recipientCount: queued, skippedCount: skipped + incomplete } });
    await audit(prisma, {
      userId: req.user!.sub,
      action: 'WA_CAMPAIGN_CREATED',
      entity: 'message_campaign',
      entityId: campaign.id,
      meta: { template: template.name, queued, skipped, incomplete, courseId: input.courseId, scheduledAt: when.toISOString() },
    });
    // "Send now": deliver right away instead of waiting for the next scheduled run.
    const delivery = when.getTime() <= Date.now() + 60_000 ? await deliverQueued(Math.min(queued, 100)) : null;
    res.status(201).json({ ok: true, campaign: updated, queued, skipped, incomplete, delivery });
  }),
);

whatsappAdminRouter.post(
  '/campaigns/:id/cancel',
  asyncHandler(async (req, res) => {
    const id = uuid(req.params.id, 'Campaign');
    const { count } = await prisma.messageLog.updateMany({ where: { campaignId: id, status: 'QUEUED' }, data: { status: 'CANCELLED' } });
    await prisma.messageCampaign.update({ where: { id }, data: { status: 'CANCELLED' } });
    await audit(prisma, { userId: req.user!.sub, action: 'WA_CAMPAIGN_CANCELLED', entity: 'message_campaign', entityId: id, meta: { cancelled: count } });
    res.json({ ok: true, cancelled: count });
  }),
);

// ───────────────────────── Reminders sent by hand (class list, student page) ─────────────────────────

// The ready-made reminders come first; the order staff are most likely to want them.
const REMINDER_ORDER = ['class_starts_soon', 'balance_due_soon', 'booking_confirmed', 'payment_thank_you'];

// GET /api/whatsapp/reminders/options — approved messages, each with the values it is filled with
// (from the ready-made set or the automatic rule that uses it; null = staff type them in).
whatsappAdminRouter.get(
  '/reminders/options',
  asyncHandler(async (_req, res) => {
    const [templates, rules] = await Promise.all([
      prisma.whatsAppTemplate.findMany({ where: { status: 'APPROVED' }, orderBy: { name: 'asc' } }),
      prisma.reminderRule.findMany({ select: { templateId: true, params: true }, orderBy: { createdAt: 'asc' } }),
    ]);
    const rank = (name: string) => (REMINDER_ORDER.includes(name) ? REMINDER_ORDER.indexOf(name) : REMINDER_ORDER.length);
    const list = templates
      .map((t) => {
        const ready = BOOKING_MESSAGES.find((m) => m.name === t.name);
        const fromRule = rules.find((r) => r.templateId === t.id)?.params as string[] | undefined;
        const params =
          ready && ready.rule.params.length === t.variableCount
            ? ready.rule.params
            : fromRule && fromRule.length === t.variableCount
              ? fromRule
              : t.variableCount === 0
                ? []
                : null;
        return { id: t.id, name: t.name, label: ready?.label ?? t.name.replace(/_/g, ' '), bodyText: t.bodyText, variableCount: t.variableCount, params };
      })
      .sort((a, b) => rank(a.name) - rank(b.name) || a.label.localeCompare(b.label));
    res.json({ ok: true, configured: isWhatsAppConfigured(), templates: list });
  }),
);

// POST /api/whatsapp/reminders/preview { templateId, params, studentIds, courseId? } — exactly what
// each student would get, and who it can't go to (no opt-in, or nothing to fill in).
whatsappAdminRouter.post(
  '/reminders/preview',
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        templateId: z.string().uuid(),
        params: paramsSchema,
        studentIds: z.array(z.string().uuid()).min(1).max(300),
        courseId: z.string().uuid().optional(),
      })
      .parse(req.body);
    const template = await approvedTemplate(input.templateId, input.params);
    const ids = [...new Set(input.studentIds)];
    const students = await prisma.student.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true, mobile: true } });
    const consents = await consentMap(students.map((s) => s.mobile));
    const recipients = [];
    for (const s of students.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))) {
      const { values, enrollment } = await studentPlaceholderValues(s.id, { courseId: input.courseId });
      recipients.push({
        studentId: s.id,
        fullName: s.fullName,
        mobile: s.mobile,
        optedIn: !env.WHATSAPP_REQUIRE_CONSENT || consents.get(s.mobile) === 'OPTED_IN',
        missing: missingDetails(input.params, values) ?? notApplicable(template.name, enrollment),
        text: fillBody(template.bodyText, fillPlaceholders(input.params, values)),
      });
    }
    res.json({ ok: true, configured: isWhatsAppConfigured(), recipients });
  }),
);

// ───────────────────────── Automatic reminder rules ─────────────────────────

const ruleSchema = z.object({
  name: z.string().trim().min(2).max(120),
  trigger: z.enum(REMINDER_TRIGGER_VALUES),
  offsetDays: z.number().int().min(-60).max(60).default(0),
  templateId: z.string().uuid(),
  params: paramsSchema,
  isEnabled: z.boolean().default(false),
});

whatsappAdminRouter.get(
  '/rules',
  asyncHandler(async (_req, res) => {
    const rules = await prisma.reminderRule.findMany({ include: { template: true }, orderBy: { createdAt: 'asc' } });
    const counts = await prisma.messageLog.groupBy({ by: ['ruleId', 'status'], where: { ruleId: { in: rules.map((r) => r.id) } }, _count: true });
    res.json({
      ok: true,
      rules: rules.map((r) => ({ ...r, statusCounts: Object.fromEntries(counts.filter((c) => c.ruleId === r.id).map((c) => [c.status, c._count])) })),
    });
  }),
);

whatsappAdminRouter.post(
  '/rules',
  asyncHandler(async (req, res) => {
    const input = ruleSchema.parse(req.body);
    await approvedTemplate(input.templateId, input.params);
    const rule = await prisma.reminderRule.create({ data: { ...input, createdById: req.user!.sub } });
    await audit(prisma, { userId: req.user!.sub, action: 'WA_RULE_CREATED', entity: 'reminder_rule', entityId: rule.id, meta: input as Prisma.InputJsonValue });
    res.status(201).json({ ok: true, rule });
  }),
);

whatsappAdminRouter.put(
  '/rules/:id',
  asyncHandler(async (req, res) => {
    const id = uuid(req.params.id, 'Rule');
    const input = ruleSchema.parse(req.body);
    await approvedTemplate(input.templateId, input.params);
    const rule = await prisma.reminderRule.update({ where: { id }, data: input });
    await audit(prisma, { userId: req.user!.sub, action: 'WA_RULE_UPDATED', entity: 'reminder_rule', entityId: id, meta: input as Prisma.InputJsonValue });
    res.json({ ok: true, rule });
  }),
);

whatsappAdminRouter.patch(
  '/rules/:id/enabled',
  asyncHandler(async (req, res) => {
    const id = uuid(req.params.id, 'Rule');
    const { isEnabled } = z.object({ isEnabled: z.boolean() }).parse(req.body);
    const rule = await prisma.reminderRule.update({ where: { id }, data: { isEnabled } });
    await audit(prisma, { userId: req.user!.sub, action: isEnabled ? 'WA_RULE_ENABLED' : 'WA_RULE_DISABLED', entity: 'reminder_rule', entityId: id });
    res.json({ ok: true, rule });
  }),
);

whatsappAdminRouter.delete(
  '/rules/:id',
  asyncHandler(async (req, res) => {
    const id = uuid(req.params.id, 'Rule');
    await prisma.messageLog.updateMany({ where: { ruleId: id, status: 'QUEUED' }, data: { status: 'CANCELLED' } });
    await prisma.reminderRule.delete({ where: { id } });
    await audit(prisma, { userId: req.user!.sub, action: 'WA_RULE_DELETED', entity: 'reminder_rule', entityId: id });
    res.json({ ok: true });
  }),
);

// ───────────────────────── Message history ─────────────────────────

whatsappAdminRouter.get(
  '/messages',
  asyncHandler(async (req, res) => {
    const q = z
      .object({
        status: z.string().max(30).optional(),
        campaignId: z.string().uuid().optional(),
        ruleId: z.string().uuid().optional(),
        studentId: z.string().uuid().optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(50),
      })
      .parse(req.query);
    const where: Prisma.MessageLogWhereInput = { status: q.status, campaignId: q.campaignId, ruleId: q.ruleId, studentId: q.studentId };
    const [total, messages] = await Promise.all([
      prisma.messageLog.count({ where }),
      prisma.messageLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    const studentIds = [...new Set(messages.map((m) => m.studentId).filter(Boolean))] as string[];
    const students = await prisma.student.findMany({ where: { id: { in: studentIds } }, select: { id: true, fullName: true } });
    res.json({
      ok: true,
      total,
      page: q.page,
      pageSize: q.pageSize,
      messages: messages.map((m) => ({ ...m, providerResponse: undefined, studentName: students.find((s) => s.id === m.studentId)?.fullName ?? null })),
    });
  }),
);

/** Failures that may succeed if tried again (not consent / recipient problems). */
const RETRYABLE = ['FAILED', 'NOT_CONFIGURED'];

// POST /api/whatsapp/messages/retry { ids } — put eligible failed messages back in the queue.
whatsappAdminRouter.post(
  '/messages/retry',
  asyncHandler(async (req, res) => {
    const { ids } = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).parse(req.body);
    const rows = await prisma.messageLog.findMany({ where: { id: { in: ids } } });
    let requeued = 0;
    const skipped: { id: string; reason: string }[] = [];
    for (const m of rows) {
      if (!RETRYABLE.includes(m.status)) {
        skipped.push({ id: m.id, reason: `${m.status} messages cannot be retried` });
        continue;
      }
      if (env.WHATSAPP_REQUIRE_CONSENT && m.studentId) {
        const s = await prisma.student.findUnique({ where: { id: m.studentId } });
        if ((await currentConsent(s?.mobile)) !== 'OPTED_IN') {
          skipped.push({ id: m.id, reason: 'No WhatsApp opt-in' });
          continue;
        }
      }
      if (!m.templateId && m.event === 'RENEWAL_REMINDER') {
        // Built-in renewal reminders retry on their own in the daily run.
        skipped.push({ id: m.id, reason: 'Renewal reminders retry automatically in the next daily run' });
        continue;
      }
      await prisma.messageLog.update({ where: { id: m.id }, data: { status: 'QUEUED', scheduledFor: new Date(), attempts: 0, error: null } });
      requeued++;
    }
    await audit(prisma, { userId: req.user!.sub, action: 'WA_MESSAGES_RETRIED', entity: 'message_log', meta: { requeued } });
    const delivery = requeued ? await deliverQueued(Math.min(requeued, 100)) : null;
    res.json({ ok: true, requeued, skipped, delivery });
  }),
);
