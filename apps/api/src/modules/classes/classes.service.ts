import type { ClassTiming, Course, CoursePlan } from '@prisma/client';
import type { Tx } from '../../lib/counters.js';
import { addDaysISO, today, toISODate } from '../../lib/dates.js';
import { totals } from '../billing/billing.service.js';
import { seatsTaken } from '../bookings/bookings.service.js';

// The "Classes" page: one place to set up a class (course), its prices (plans) and
// class times (batches), and put it on the website. Words here are shown to staff.

export type ClassStatus = 'DRAFT' | 'LIVE' | 'PAUSED' | 'CLOSED';

type CourseWith = Course & { plans: CoursePlan[]; timings: ClassTiming[] };

/** One status instead of three switches (open for enrolment, on website, sold online). */
export function statusOf(c: CourseWith): ClassStatus {
  if (!c.isActive) return 'CLOSED';
  if (!c.isPublished) return 'DRAFT';
  return c.plans.some((p) => p.isActive && p.isOnlinePurchasable) ? 'LIVE' : 'PAUSED';
}

/** What is still needed before the class can go on the website (plain words, shown as-is). */
export function missingFor(c: CourseWith, status: ClassStatus): string[] {
  const missing: string[] = [];
  if (!c.deliveryMode) missing.push('Choose where the class happens');
  if (!c.publicSummary?.trim()) missing.push('Write a short description');
  if (status === 'LIVE') {
    if (!c.plans.some((p) => p.isActive && p.pricePaise > 0n)) missing.push('Add a price');
    if (!c.timings.some((t) => t.isActive)) missing.push(c.category === 'TEACHER_TRAINING' ? 'Add a group' : 'Add a class time');
  }
  return missing;
}

// ───────────────────────── Names ─────────────────────────

export const DAY_ORDER = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const SHORT: Record<string, string> = { MON: 'Mon', TUE: 'Tue', WED: 'Wed', THU: 'Thu', FRI: 'Fri', SAT: 'Sat', SUN: 'Sun' };

export function daysText(days: string[]): string {
  const sorted = DAY_ORDER.filter((d) => days.includes(d));
  if (sorted.length === 7) return 'Every day';
  if (sorted.join() === 'MON,TUE,WED,THU,FRI') return 'Mon–Fri';
  if (sorted.join() === 'MON,TUE,WED,THU,FRI,SAT') return 'Mon–Sat';
  return sorted.map((d) => SHORT[d]).join(', ');
}

function time12(hhmm: string, withMeridiem = true) {
  const [h, m] = hhmm.split(':').map(Number);
  const hh = ((h + 11) % 12) + 1;
  const base = m ? `${hh}:${String(m).padStart(2, '0')}` : `${hh}`;
  return withMeridiem ? `${base} ${h < 12 ? 'am' : 'pm'}` : base;
}

/** "7–8 am", "6:30–7:30 pm", "11:30 am–12:30 pm". */
export function timeRange(start: string | null, end: string | null): string {
  if (!start) return '';
  if (!end) return time12(start);
  const sameHalf = Number(start.slice(0, 2)) < 12 === Number(end.slice(0, 2)) < 12;
  return sameHalf ? `${time12(start, false)}–${time12(end)}` : `${time12(start)}–${time12(end)}`;
}

const shortDate = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

/** The class time's name, made from its details, e.g. "Mon, Wed, Fri · 7–8 am" or "Starts 11 Jan 2027 · Sat, Sun · 7 am–1 pm". */
export function timeName(t: { days: string[]; startTime: string | null; endTime: string | null; startsOn: string | null }): string {
  return [t.startsOn ? `Starts ${shortDate(t.startsOn)}` : null, t.days.length ? daysText(t.days) : null, timeRange(t.startTime, t.endTime) || null]
    .filter(Boolean)
    .join(' · ');
}

export const hhmm = (d: Date | null) => (d ? d.toISOString().slice(11, 16) : null);
export const timeValue = (v: string | null | undefined) => (v ? new Date(`1970-01-01T${v}:00.000Z`) : v === null ? null : undefined);

/** "1 month", "200 hours", "45 days". */
export function priceName(durationType: string, durationValue?: number | null): string {
  switch (durationType) {
    case 'MONTH_1':
      return '1 month';
    case 'MONTH_3':
      return '3 months';
    case 'MONTH_12':
      return '12 months';
    case 'HRS_200':
      return '200 hours';
    case 'HRS_300':
      return '300 hours';
    case 'HRS_600':
      return '600 hours';
    default:
      return `${durationValue ?? 30} days`;
  }
}

/** A web address from a name: "Regular Studio Yoga" → "regular-studio-yoga", made unique. */
export async function uniqueSlug(tx: Tx, name: string, exceptId?: string): Promise<string> {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'class';
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const taken = await tx.course.findFirst({ where: { slug, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
    if (!taken) return slug;
  }
}

// ───────────────────────── Presenting a class ─────────────────────────

export async function presentClass(tx: Tx, c: CourseWith) {
  const status = statusOf(c);
  const todayStr = today();
  const times = [];
  for (const t of c.timings.filter((x) => x.isActive)) {
    const startsOn = t.startsOn ? toISODate(t.startsOn) : null;
    // Seats taken now: a group by its start date; a regular class over the coming month.
    const from = startsOn ?? todayStr;
    const booked = await seatsTaken(tx, t.id, from, startsOn ?? addDaysISO(todayStr, 30));
    times.push({
      id: t.id,
      name: t.label,
      days: Array.isArray(t.days) ? (t.days as string[]) : [],
      startTime: hhmm(t.startTime),
      endTime: hhmm(t.endTime),
      seats: t.capacity,
      startsOn,
      booked,
      started: !!startsOn && startsOn < todayStr,
    });
  }
  const prices = c.plans
    .filter((p) => p.isActive)
    .map((p) => ({
      id: p.id,
      name: p.title,
      durationType: p.durationType,
      durationValue: p.durationValue,
      pricePaise: p.pricePaise,
      totalPaise: totals(p.pricePaise, 0n).totalPaise,
      depositPaise: p.depositPaise,
    }));
  const deposits = [...new Set(prices.map((p) => p.depositPaise?.toString() ?? null))];
  return {
    id: c.id,
    name: c.name,
    type: c.category,
    discipline: c.discipline,
    where: c.deliveryMode,
    status,
    missingToGoLive: missingFor(c, 'LIVE'),
    webAddress: c.slug,
    description: c.publicSummary,
    forWhom: c.publicForWhom,
    imageUrl: c.imageUrl,
    order: c.displayOrder,
    minAge: c.minAge,
    /** The class's deposit when every price takes the same one (the form sets it for the whole class). */
    depositPaise: deposits.length === 1 ? deposits[0] : prices[0]?.depositPaise?.toString() ?? null,
    prices,
    times,
  };
}

export const classInclude = {
  plans: { orderBy: { pricePaise: 'asc' as const } },
  timings: { orderBy: [{ startsOn: 'asc' as const }, { label: 'asc' as const }] },
};
