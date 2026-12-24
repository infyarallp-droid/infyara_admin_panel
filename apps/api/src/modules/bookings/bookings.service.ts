import type { Booking, ClassTiming, Course, CoursePlan, CustomerAccount, PaymentOrder, UserRole } from '@prisma/client';
import { Prisma } from '@prisma/client';
import {
  ageOn,
  bookingDetailsSchema,
  bookingHealthSchema,
  bookingTrainingSchema,
  DATA_PROCESSING_CONSENT_TEXT,
  DEFAULT_HIGH_RISK_HEALTH_KEYS,
  DEFAULT_ONLINE_CLAUSES,
  diffDaysISO,
  REFUND_POLICY_ACK_TEXT,
  WHATSAPP_CONSENT_TEXT,
  type BookingAgreements,
  type BookingDetails,
  type BookingHealth,
  type BookingSignature,
  type BookingSignInput,
  type BookingTraining,
} from '@moksha/shared';
import { prisma } from '../../lib/prisma.js';
import { HttpError } from '../../lib/http.js';
import { notify } from '../../lib/notify.js';
import { audit } from '../../lib/audit.js';
import { nextCounter, nextStudentCode, type Tx } from '../../lib/counters.js';
import { addDaysISO, businessDate, dateOnly, requireISODate, today, toISODate } from '../../lib/dates.js';
import { putObject } from '../../lib/storage.js';
import { isRazorpayConfigured } from '../../lib/razorpay.js';
import { createInvoiceForEnrollment, recordPaymentTx, totals } from '../billing/billing.service.js';
import { findOverlappingEnrollment, lockStudent, overlapMessage, periodEnd } from '../enrollments/enrollments.service.js';
import { archiveConsentPdf, type SignatureEvidence, type StoredSnapshot } from '../consent/consent.service.js';
import { recordConsent } from '../messaging/consent.service.js';
import { notifyAdmission, notifyPaymentReceived } from '../messaging/messaging.service.js';
import {
  createBookingOrder,
  initiateRefund,
  markAttempted,
  methodToMode,
  type CapturedPaymentArgs,
} from '../payments/payments.service.js';

// Online bookings: plan + batch → details → health → agreements → signature → payment.
// Nothing is written to students / enrolments / invoices / consent forms until the booking
// is confirmed, so an abandoned booking never leaves a studio record behind.
//
// Health answers never stop or hold a booking: the trainer is told and adapts the practice.
// A booking is confirmed as soon as it is paid. The staff-approval tools (approve, ask for more,
// offer another course, say no and refund) only apply to a course whose "requires certificate"
// flag is set in the database; no admin screen sets it, so today no booking waits for approval.

export const HOLD_MINUTES = 15;
const DRAFT_TTL_DAYS = 7;
const MAX_START_DAYS = 90;
const BALANCE_DUE_DAYS_BEFORE_START = 7;
const MAX_DOCUMENTS = 6;
const MAX_DOCUMENT_BYTES = 3 * 1024 * 1024;
const REVIEW_REMIND_HOURS = 24;
const REVIEW_REMIND_HOURS_URGENT = 4;
const REVIEW_ESCALATE_HOURS = 48;

const rupees = (paise: bigint) => Number(paise) / 100;
const inr = (paise: bigint) => `₹${rupees(paise).toLocaleString('en-IN')}`;
const json = (v: unknown) => v as Prisma.InputJsonValue;

const LINK_REQUIRED_MESSAGE =
  'Your studio record needs to be linked to this account before booking online. Please contact the studio — it only takes a minute.';

// ───────────────────────── Shapes of the JSON columns ─────────────────────────

interface ClauseSet {
  safety: string[];
  policies: string[];
  conduct: string[];
  final: string[];
  online?: string[];
}

export interface BookingTemplate {
  version: number;
  title: string;
  healthOptions: { key: string; label: string }[];
  clauses: Required<ClauseSet>;
  highRiskKeys: string[];
}

interface SignedConsent {
  at: string;
  templateVersion: number;
  title: string;
  snapshot: { healthOptions: { key: string; label: string }[]; clauses: ClauseSet };
  signature: BookingSignature;
  guardian: { relation: string; phone: string; signature: BookingSignature } | null;
  ip: string | null;
  userAgent: string | null;
}

export interface BookingConsentData {
  health?: BookingHealth;
  agreements?: BookingAgreements;
  signed?: SignedConsent;
}

interface OfferData {
  coursePlanId: string;
  classTimingId: string | null;
  mode: 'STUDIO' | 'ONLINE';
  startDate: string;
  endDate: string;
  feePaise: string;
  message: string;
  offeredAt: string;
  offeredById: string;
}

const consentOf = (b: Pick<Booking, 'consent'>) => ({ ...((b.consent ?? {}) as unknown as BookingConsentData) });
const offerOf = (b: Pick<Booking, 'offer'>) => (b.offer ?? null) as unknown as OfferData | null;
const conditionsOf = (h: BookingHealth | undefined) =>
  Object.entries(h?.flags ?? {})
    .filter(([key, on]) => on && key !== 'none_fit')
    .map(([key]) => key);
const hasHealthToReview = (h: BookingHealth | undefined) => conditionsOf(h).length > 0 || !!h?.other?.trim();
const REVIEW_LABEL: Record<string, string> = { CERTIFICATE: 'certificate', HEALTH: 'health answers' };

// ───────────────────────── Template, batches and seats ─────────────────────────

/** The active consent template, with the online clauses and high-risk list filled in. */
export async function bookingTemplate(tx: Tx = prisma): Promise<BookingTemplate> {
  const t = await tx.consentTemplate.findFirst({ where: { isActive: true }, orderBy: { version: 'desc' } });
  const s = t?.sections as unknown as { healthOptions?: { key: string; label: string }[]; clauses?: ClauseSet; highRiskKeys?: string[] } | undefined;
  if (!t || !s?.clauses || !Array.isArray(s.healthOptions)) {
    throw new HttpError(503, 'Online booking is not available right now — please contact the studio.');
  }
  return {
    version: t.version,
    title: t.title,
    healthOptions: s.healthOptions,
    clauses: {
      safety: s.clauses.safety ?? [],
      policies: s.clauses.policies ?? [],
      conduct: s.clauses.conduct ?? [],
      final: s.clauses.final ?? [],
      online: s.clauses.online?.length ? s.clauses.online : DEFAULT_ONLINE_CLAUSES,
    },
    highRiskKeys: s.highRiskKeys ?? DEFAULT_HIGH_RISK_HEALTH_KEYS,
  };
}

const DAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const DAY_NAMES: Record<string, string> = { SUN: 'Sunday', MON: 'Monday', TUE: 'Tuesday', WED: 'Wednesday', THU: 'Thursday', FRI: 'Friday', SAT: 'Saturday' };

/** A batch's meeting days as MON..SUN codes (empty = not set). */
export function timingDays(t: Pick<ClassTiming, 'days'>): string[] {
  if (!Array.isArray(t.days)) return [];
  return (t.days as unknown[]).map((d) => String(d).slice(0, 3).toUpperCase()).filter((d) => DAY_CODES.includes(d));
}
const weekdayOf = (iso: string) => DAY_CODES[new Date(`${iso}T00:00:00Z`).getUTCDay()];
export const timeLabel = (d: Date | null) => (d ? d.toISOString().slice(11, 16) : null);

/** Seats in a batch taken during [start, end]: active enrolments + bookings holding a seat. */
export async function seatsTaken(tx: Tx, classTimingId: string, startISO: string, endISO: string, excludeBookingId?: string) {
  const overlap = { startDate: { lte: dateOnly(endISO) }, endDate: { gte: dateOnly(startISO) } };
  const enrolled = await tx.enrollment.count({ where: { classTimingId, status: 'ACTIVE', ...overlap } });
  const holding = await tx.booking.count({
    where: {
      classTimingId,
      ...overlap,
      ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
      OR: [{ status: 'PAYMENT_PENDING', holdExpiresAt: { gt: new Date() } }, { status: 'UNDER_REVIEW' }],
    },
  });
  return enrolled + holding;
}

/** Lock a batch row so seat counts and holds for it happen one at a time. */
async function lockTiming(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "class_timings" WHERE "id" = ${id}::uuid FOR UPDATE`;
}

async function assertSeat(tx: Tx, timing: ClassTiming | null, startISO: string, endISO: string, excludeBookingId?: string) {
  if (!timing || timing.capacity == null) return;
  await lockTiming(tx, timing.id);
  if ((await seatsTaken(tx, timing.id, startISO, endISO, excludeBookingId)) >= timing.capacity) {
    throw new HttpError(409, `The ${timing.label} batch is full. Please choose another batch.`, { code: 'BATCH_FULL' });
  }
}

async function nextBookingNo(tx: Tx): Promise<string> {
  const n = await nextCounter(tx, 'booking', async () => {
    const rows = await tx.$queryRaw<{ max: number | null }[]>`
      SELECT MAX(CAST(SUBSTRING("booking_no" FROM '([0-9]+)$') AS INTEGER)) AS max FROM "bookings"`;
    return Number(rows[0]?.max ?? 0);
  });
  return `BK-${String(n).padStart(4, '0')}`;
}

// ───────────────────────── Choosing a plan, batch and date ─────────────────────────

type PlanWithCourse = CoursePlan & { course: Course & { timings: ClassTiming[] } };
export interface Selection {
  plan: PlanWithCourse;
  timing: ClassTiming | null;
  startISO: string;
  endISO: string;
  mode: 'STUDIO' | 'ONLINE';
}
export interface SelectionInput {
  coursePlanId: string;
  classTimingId?: string | null;
  startDate?: string | null;
  mode?: string | null;
}

/** Validate a plan + batch + start date (+ studio/online for courses that run both ways). */
export async function resolveSelection(tx: Tx, input: SelectionInput, opts: { staffOffer?: boolean } = {}): Promise<Selection> {
  const plan = await tx.coursePlan.findUnique({
    where: { id: input.coursePlanId },
    include: { course: { include: { timings: { where: { isActive: true }, orderBy: { label: 'asc' } } } } },
  });
  if (!plan || !plan.isActive || !plan.course.isActive || (!opts.staffOffer && !plan.isOnlinePurchasable)) {
    throw new HttpError(404, 'This plan is not available to book online');
  }
  if (plan.pricePaise <= 0n) throw new HttpError(409, 'This plan has no fee set — please contact the studio');

  const timings = plan.course.timings;
  let timing: ClassTiming | null = null;
  if (input.classTimingId) {
    timing = timings.find((t) => t.id === input.classTimingId) ?? null;
    if (!timing) throw new HttpError(400, 'Choose one of the batches shown for this course');
  } else if (timings.length) {
    throw new HttpError(400, 'Choose a batch');
  }

  const todayStr = today();
  let startISO: string;
  if (timing?.startsOn) {
    startISO = toISODate(timing.startsOn);
    if (startISO < todayStr) throw new HttpError(409, `The ${timing.label} batch has already started. Please choose another batch.`);
  } else {
    if (!input.startDate) throw new HttpError(400, 'Choose a start date');
    startISO = requireISODate(input.startDate, 'Start date');
    if (startISO < todayStr) throw new HttpError(400, 'The start date cannot be in the past');
    if (startISO > addDaysISO(todayStr, MAX_START_DAYS)) throw new HttpError(400, `Choose a start date within the next ${MAX_START_DAYS} days`);
    const days = timing ? timingDays(timing) : [];
    if (days.length && !days.includes(weekdayOf(startISO))) {
      throw new HttpError(400, `This batch meets on ${days.map((d) => DAY_NAMES[d]).join(', ')}. Choose a start date on one of those days.`);
    }
  }

  let mode: 'STUDIO' | 'ONLINE' = 'STUDIO';
  if (plan.course.deliveryMode === 'ONLINE') mode = 'ONLINE';
  else if (plan.course.deliveryMode === 'HYBRID') {
    if (input.mode !== 'STUDIO' && input.mode !== 'ONLINE') throw new HttpError(400, 'Choose whether you will join in the studio or online');
    mode = input.mode;
  }
  return { plan, timing, startISO, endISO: periodEnd(startISO, plan), mode };
}

/** Already enrolled / unlinked studio record / another booking of this course under review. */
async function assertCanBook(tx: Tx, account: CustomerAccount, sel: Selection, excludeBookingId?: string) {
  const courseId = sel.plan.courseId;
  if (account.studentId) {
    const clash = await findOverlappingEnrollment(tx, { studentId: account.studentId, courseId, startISO: sel.startISO, endISO: sel.endISO });
    if (clash) {
      throw new HttpError(409, `${overlapMessage(clash).replace('Student is', 'You are')}. Please choose a later start date.`, { code: 'ALREADY_ENROLLED' });
    }
  } else if (await tx.student.findUnique({ where: { mobile: account.mobile }, select: { id: true } })) {
    throw new HttpError(409, LINK_REQUIRED_MESSAGE, { code: 'LINK_REQUIRED' });
  }
  const pending = await tx.booking.findFirst({
    where: {
      accountId: account.id,
      status: 'UNDER_REVIEW',
      coursePlan: { courseId },
      startDate: { lte: dateOnly(sel.endISO) },
      endDate: { gte: dateOnly(sel.startISO) },
      ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
    },
  });
  if (pending) {
    throw new HttpError(409, `You already have a booking for this course that the studio is reviewing (${pending.bookingNo}).`, { code: 'ALREADY_BOOKED' });
  }
}

/** Start a booking (or update the open one for the same course) with the chosen plan, batch and date. */
export async function startBooking(account: CustomerAccount, input: SelectionInput) {
  return prisma.$transaction(async (tx) => {
    const sel = await resolveSelection(tx, input);
    await assertCanBook(tx, account, sel);
    if (sel.timing?.capacity != null && (await seatsTaken(tx, sel.timing.id, sel.startISO, sel.endISO)) >= sel.timing.capacity) {
      throw new HttpError(409, `The ${sel.timing.label} batch is full. Please choose another batch.`, { code: 'BATCH_FULL' });
    }
    const data = {
      coursePlanId: sel.plan.id,
      classTimingId: sel.timing?.id ?? null,
      mode: sel.mode,
      startDate: dateOnly(sel.startISO),
      endDate: dateOnly(sel.endISO),
    };
    const open = await tx.booking.findFirst({
      where: { accountId: account.id, coursePlan: { courseId: sel.plan.courseId }, status: { in: ['DRAFT', 'PAYMENT_PENDING'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (open) {
      const changed =
        open.coursePlanId !== data.coursePlanId ||
        open.classTimingId !== data.classTimingId ||
        open.mode !== data.mode ||
        toISODate(open.startDate) !== sel.startISO;
      if (!changed) return open;
      const consent = consentOf(open);
      delete consent.signed; // a different booking means signing again
      return tx.booking.update({
        where: { id: open.id },
        data: { ...data, status: 'DRAFT', holdExpiresAt: null, reviewReasons: [], consent: json(consent) },
      });
    }
    return tx.booking.create({ data: { ...data, bookingNo: await nextBookingNo(tx), accountId: account.id } });
  });
}

// ───────────────────────── Reading a booking ─────────────────────────

export const bookingInclude = {
  coursePlan: { include: { course: true } },
  classTiming: true,
  documents: { orderBy: { createdAt: 'asc' as const } },
  account: { select: { id: true, fullName: true, mobile: true, email: true, studentId: true } },
} satisfies Prisma.BookingInclude;
export type FullBooking = Prisma.BookingGetPayload<{ include: typeof bookingInclude }>;

/** A booking of this account (404 for anyone else's). */
export async function ownBooking(account: CustomerAccount, id: string): Promise<FullBooking> {
  const b = await prisma.booking.findFirst({ where: { id, accountId: account.id }, include: bookingInclude });
  if (!b) throw new HttpError(404, 'Booking not found');
  return b;
}

const presentBatch = (t: ClassTiming | null) =>
  t ? { id: t.id, label: t.label, days: timingDays(t), startTime: timeLabel(t.startTime), endTime: timeLabel(t.endTime), startsOn: t.startsOn ? toISODate(t.startsOn) : null } : null;

async function presentOffer(o: OfferData | null) {
  if (!o) return null;
  const plan = await prisma.coursePlan.findUnique({ where: { id: o.coursePlanId }, include: { course: true } });
  const timing = o.classTimingId ? await prisma.classTiming.findUnique({ where: { id: o.classTimingId } }) : null;
  return {
    course: plan?.course.name ?? null,
    plan: plan?.title ?? null,
    batch: presentBatch(timing),
    mode: o.mode,
    startDate: o.startDate,
    endDate: o.endDate,
    feePaise: o.feePaise,
    message: o.message,
    offeredAt: o.offeredAt,
  };
}

/** What the student sees. Signature images and staff-only notes are never sent back. */
export async function presentBookingForStudent(b: FullBooking) {
  const consent = consentOf(b);
  return {
    id: b.id,
    bookingNo: b.bookingNo,
    status: b.status,
    mode: b.mode,
    course: {
      id: b.coursePlan.course.id,
      name: b.coursePlan.course.name,
      slug: b.coursePlan.course.slug,
      category: b.coursePlan.course.category,
      requiresCertificate: b.coursePlan.course.requiresCertificate,
      minAge: b.coursePlan.course.minAge,
    },
    plan: {
      id: b.coursePlan.id,
      title: b.coursePlan.title,
      pricePaise: b.coursePlan.pricePaise,
      /** Fee incl. tax, and the deposit when the plan takes one: what the student will pay. */
      totalPaise: totals(b.coursePlan.pricePaise, 0n).totalPaise,
      depositPaise:
        b.coursePlan.depositPaise != null && b.coursePlan.depositPaise > 0n && b.coursePlan.depositPaise < totals(b.coursePlan.pricePaise, 0n).totalPaise
          ? b.coursePlan.depositPaise
          : null,
    },
    batch: presentBatch(b.classTiming),
    startDate: toISODate(b.startDate),
    endDate: toISODate(b.endDate),
    feePaise: b.feePaise,
    amountDuePaise: b.amountDuePaise,
    isDeposit: b.isDeposit,
    holdExpiresAt: b.status === 'PAYMENT_PENDING' ? b.holdExpiresAt : null,
    details: b.details,
    health: consent.health ?? null,
    agreements: consent.agreements ?? null,
    training: b.trainingAnswers,
    signed: consent.signed ? { at: consent.signed.at, method: consent.signed.signature.method, name: consent.signed.signature.name } : null,
    documents: b.documents.map((d) => ({ id: d.id, kind: d.kind, fileName: d.fileName, mimeType: d.mimeType, sizeBytes: d.sizeBytes, createdAt: d.createdAt })),
    review: b.status === 'UNDER_REVIEW' || b.status === 'DECLINED' ? { reasons: b.reviewReasons, startedAt: b.reviewStartedAt } : null,
    studentMessage: b.studentMessage,
    infoRequestedAt: b.infoRequestedAt,
    studentReply: b.studentReply,
    repliedAt: b.repliedAt,
    offer: await presentOffer(offerOf(b)),
    hasConsentPdf: !!b.consentFormId,
    confirmedAt: b.confirmedAt,
    createdAt: b.createdAt,
  };
}

/** Details and last answers from the student's studio record, to fill the form in for them. */
export async function prefillFor(account: CustomerAccount) {
  if (!account.studentId) return null;
  const s = await prisma.student.findUnique({ where: { id: account.studentId } });
  if (!s) return null;
  const last = await prisma.consentForm.findFirst({ where: { studentId: s.id, status: 'FINALIZED' }, orderBy: { finalizedAt: 'desc' } });
  const tpl = await bookingTemplate().catch(() => null);
  const recent = last?.finalizedAt && Date.now() - last.finalizedAt.getTime() < 365 * 86_400_000;
  const details = {
    dob: s.dob ? toISODate(s.dob) : null,
    gender: s.gender,
    address: s.address,
    emergencyContact: { name: s.emergencyContactName, relation: s.emergencyContactRelation, phone: s.emergencyContactPhone },
  };
  const online = (last?.clauseSnapshot as unknown as StoredSnapshot | null)?.online;
  const previousHealth = last
    ? {
        flags: Object.fromEntries(Object.entries((last.healthFlags as Record<string, boolean>) ?? {}).filter(([, on]) => on)),
        ...(last.healthOther ? { other: last.healthOther } : {}),
        ...(online?.healthNotes && Object.keys(online.healthNotes).length ? { notes: online.healthNotes } : {}),
        ...(online?.doctorClearance != null ? { doctorClearance: online.doctorClearance } : {}),
      }
    : null;
  return {
    details,
    previousConsent:
      last && recent
        ? {
            signedOn: businessDate(last.finalizedAt!),
            sameWording: !!tpl && last.templateVersion === tpl.version,
            health: { flags: last.healthFlags as Record<string, boolean>, other: last.healthOther },
          }
        : null,
    quickConfirm: quickConfirmFor(details, previousHealth, last && recent && tpl && last.templateVersion === tpl.version ? { tpl, signedOn: businessDate(last.finalizedAt!) } : null),
  };
}

/**
 * Returning students: when their studio record has complete details and their last signed form
 * (same wording, within a year) has valid health answers, the website offers "Yes, still correct"
 * instead of the details and health steps.
 */
function quickConfirmFor(
  details: { dob: string | null; gender: string | null; address: string | null; emergencyContact: { name: string | null; relation: string | null; phone: string | null } },
  health: BookingHealth | null,
  ctx: { tpl: BookingTemplate; signedOn: string } | null,
) {
  if (!ctx || !health) return null;
  const d = bookingDetailsSchema.safeParse({
    dob: details.dob ?? '',
    gender: details.gender || undefined,
    address: details.address ?? '',
    emergencyContact: { name: details.emergencyContact.name ?? '', relation: details.emergencyContact.relation ?? '', phone: details.emergencyContact.phone ?? '' },
  });
  const h = bookingHealthSchema.safeParse(health);
  if (!d.success || !h.success) return null;
  try {
    validateHealth(h.data, ctx.tpl);
  } catch {
    return null;
  }
  const labels = Object.fromEntries(ctx.tpl.healthOptions.map((o) => [o.key, o.label]));
  return {
    signedOn: ctx.signedOn,
    details: d.data,
    health: h.data,
    /** Plain list for the "is this still right?" card. */
    healthSummary: conditionsOf(h.data).map((k) => labels[k] ?? k),
  };
}

// ───────────────────────── Filling in the form ─────────────────────────

function validateHealth(h: BookingHealth, tpl: BookingTemplate) {
  const known = new Set(tpl.healthOptions.map((o) => o.key));
  for (const key of Object.keys(h.flags)) if (!known.has(key)) throw new HttpError(400, 'Unknown health option — please reload the page');
  const conditions = conditionsOf(h);
  if (h.flags.none_fit && conditions.length) throw new HttpError(400, '"I am currently fit" cannot be ticked together with a condition');
  if (!Object.values(h.flags).some(Boolean) && !h.other) throw new HttpError(400, 'Tick "I am currently fit", or each condition that applies to you');
  for (const key of Object.keys(h.notes ?? {})) {
    if (!h.flags[key]) throw new HttpError(400, 'Details were given for a condition that is not ticked');
  }
}

function checkAge(details: BookingDetails, b: { startDate: Date; coursePlan: { course: Course } }) {
  const startISO = toISODate(b.startDate);
  if (details.dob >= today()) throw new HttpError(400, 'Check the date of birth');
  const age = ageOn(details.dob, startISO);
  if (age < 3 || age > 110) throw new HttpError(400, 'Check the date of birth');
  const min = b.coursePlan.course.minAge;
  if (min != null && age < min) throw new HttpError(400, `This course is for ages ${min} and over`, { code: 'TOO_YOUNG' });
  return age;
}

export interface StepInput {
  details?: BookingDetails;
  health?: BookingHealth;
  agreements?: BookingAgreements;
  training?: BookingTraining;
}

/** Save one or more steps. Any change after signing means signing again. */
export async function saveSteps(account: CustomerAccount, id: string, input: StepInput) {
  const b = await ownBooking(account, id);
  if (b.status !== 'DRAFT' && b.status !== 'PAYMENT_PENDING') throw new HttpError(409, 'This booking can no longer be changed');
  const tpl = await bookingTemplate();
  const consent = consentOf(b);
  const data: Prisma.BookingUpdateInput = {};

  if (input.details) {
    checkAge(input.details, b);
    data.details = json(input.details);
  }
  if (input.health) {
    validateHealth(input.health, tpl);
    consent.health = input.health;
  }
  if (input.agreements) consent.agreements = input.agreements;
  if (input.training) {
    if (b.coursePlan.course.category !== 'TEACHER_TRAINING') throw new HttpError(400, 'These questions are only for teacher training');
    data.trainingAnswers = json(input.training);
  }
  delete consent.signed;

  return prisma.booking.update({
    where: { id: b.id },
    data: { ...data, consent: json(consent), status: 'DRAFT', holdExpiresAt: null, reviewReasons: [] },
    include: bookingInclude,
  });
}

// ───────────────────────── Documents (certificate, doctor's note) ─────────────────────────

const DOC_TYPES: { mime: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { mime: 'application/pdf', ext: '.pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/png', ext: '.png', test: (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) },
  { mime: 'image/jpeg', ext: '.jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/webp', ext: '.webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
];

export async function addDocument(account: CustomerAccount, id: string, input: { kind: 'CERTIFICATE' | 'DOCTOR_NOTE'; fileName?: string; dataUrl: string }) {
  const b = await ownBooking(account, id);
  if (!['DRAFT', 'PAYMENT_PENDING', 'UNDER_REVIEW'].includes(b.status)) throw new HttpError(409, 'Documents can no longer be added to this booking');
  if (b.documents.length >= MAX_DOCUMENTS) throw new HttpError(409, `At most ${MAX_DOCUMENTS} files can be added to a booking`);
  const m = /^data:[a-z]+\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(input.dataUrl);
  if (!m) throw new HttpError(400, 'Upload a photo (JPG, PNG, WEBP) or a PDF');
  const bytes = Buffer.from(m[1], 'base64');
  if (!bytes.length) throw new HttpError(400, 'The file is empty');
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new HttpError(400, 'The file is too large — keep it under 3 MB');
  // The type is decided by the file's contents, never by its name or the browser's claim.
  const type = DOC_TYPES.find((t) => t.test(bytes));
  if (!type) throw new HttpError(400, 'Upload a photo (JPG, PNG, WEBP) or a PDF');

  let stored;
  try {
    stored = await putObject('booking-docs', `${input.kind.toLowerCase()}${type.ext}`, bytes, type.mime);
  } catch (err) {
    console.error('[bookings] document upload failed', err);
    throw new HttpError(503, 'The file could not be saved just now. Please try again in a moment.');
  }
  const doc = await prisma.bookingDocument.create({
    data: {
      bookingId: b.id,
      kind: input.kind,
      fileKey: stored.key,
      fileName: input.fileName?.replace(/[^\w.\- ()]+/g, '_').slice(0, 120) || null,
      mimeType: type.mime,
      sizeBytes: bytes.length,
    },
  });
  if (b.status === 'UNDER_REVIEW') {
    await notifyReviewers(b, `New file for booking ${b.bookingNo}`, `${b.account.fullName} added a ${input.kind === 'CERTIFICATE' ? 'certificate' : "doctor's note"}.`);
  }
  return doc;
}

export async function removeDocument(account: CustomerAccount, id: string, docId: string) {
  const b = await ownBooking(account, id);
  if (b.status !== 'DRAFT' && b.status !== 'PAYMENT_PENDING') throw new HttpError(409, 'Files can no longer be removed from this booking');
  const { count } = await prisma.bookingDocument.deleteMany({ where: { id: docId, bookingId: b.id } });
  if (!count) throw new HttpError(404, 'File not found');
}

// ───────────────────────── Signing ─────────────────────────

/** Check every step is complete, then freeze the wording with the signature. */
export async function signBooking(account: CustomerAccount, id: string, input: BookingSignInput, ctx: { ip: string | null; userAgent: string | null }) {
  const b = await ownBooking(account, id);
  if (b.status !== 'DRAFT' && b.status !== 'PAYMENT_PENDING') throw new HttpError(409, 'This booking can no longer be signed');
  const tpl = await bookingTemplate();
  const consent = consentOf(b);
  const course = b.coursePlan.course;
  const isTraining = course.category === 'TEACHER_TRAINING';

  const details = bookingDetailsSchema.safeParse(b.details);
  if (!details.success) throw new HttpError(400, 'Please complete your details first', { step: 'details' });
  const age = checkAge(details.data, b);

  const health = bookingHealthSchema.safeParse(consent.health);
  if (!health.success) throw new HttpError(400, 'Please complete the health questions first', { step: 'health' });
  validateHealth(health.data, tpl);

  if (isTraining && !bookingTrainingSchema.safeParse(b.trainingAnswers).success) {
    throw new HttpError(400, 'Please answer the teacher training questions first', { step: 'training' });
  }
  if (course.requiresCertificate && !b.documents.some((d) => d.kind === 'CERTIFICATE')) {
    throw new HttpError(400, 'Please upload your teacher training certificate', { step: 'training' });
  }

  const a = consent.agreements;
  const missing = [
    !a?.safety && 'Consent & safety',
    !a?.policies && 'Studio policies',
    !a?.conduct && 'Code of conduct',
    !a?.final && 'Final acknowledgement',
    b.mode === 'ONLINE' && !a?.online && 'Online classes',
    !a?.dataProcessing && 'Use of your health information',
    !a?.refundPolicy && 'Refund policy',
  ].filter(Boolean);
  if (missing.length) throw new HttpError(400, `Please tick: ${missing.join(', ')}`, { step: 'agreements' });

  const minor = age < 18;
  if (minor && !input.guardian) throw new HttpError(400, 'A parent or guardian must also sign for students under 18', { step: 'sign' });

  consent.signed = {
    at: new Date().toISOString(),
    templateVersion: tpl.version,
    title: tpl.title,
    snapshot: {
      healthOptions: tpl.healthOptions,
      clauses: {
        safety: tpl.clauses.safety,
        policies: tpl.clauses.policies,
        conduct: tpl.clauses.conduct,
        final: tpl.clauses.final,
        ...(b.mode === 'ONLINE' ? { online: tpl.clauses.online } : {}),
      },
    },
    signature: input.signature,
    guardian: minor && input.guardian ? input.guardian : null,
    ip: ctx.ip,
    userAgent: ctx.userAgent?.slice(0, 300) ?? null,
  };
  // Health answers never hold a booking; only a course flagged as needing a certificate does (none today).
  const reviewReasons = course.requiresCertificate ? ['CERTIFICATE'] : [];
  return prisma.booking.update({
    where: { id: b.id },
    data: { consent: json(consent), reviewReasons, status: 'DRAFT', holdExpiresAt: null },
    include: bookingInclude,
  });
}

// ───────────────────────── Paying ─────────────────────────

/** Hold a seat for HOLD_MINUTES, fix the amount (deposit or full fee) and open a Razorpay order. */
export async function startPayment(account: CustomerAccount, id: string) {
  if (!isRazorpayConfigured()) throw new HttpError(503, 'Online payments are not set up yet — please contact the studio.');
  const booking = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "bookings" WHERE "id" = ${id}::uuid AND "account_id" = ${account.id}::uuid FOR UPDATE`;
    const b = await tx.booking.findFirst({ where: { id, accountId: account.id } });
    if (!b) throw new HttpError(404, 'Booking not found');
    if (b.status === 'UNDER_REVIEW' || b.status === 'CONFIRMED') throw new HttpError(409, 'This booking is already paid');
    if (b.status !== 'DRAFT' && b.status !== 'PAYMENT_PENDING') throw new HttpError(409, 'This booking can no longer be paid. Please start a new booking.');
    if (!consentOf(b).signed) throw new HttpError(400, 'Please sign the form before paying', { code: 'NOT_SIGNED', step: 'sign' });

    const sel = await resolveSelection(tx, { coursePlanId: b.coursePlanId, classTimingId: b.classTimingId, startDate: toISODate(b.startDate), mode: b.mode });
    await assertCanBook(tx, account, sel, b.id);
    await assertSeat(tx, sel.timing, sel.startISO, sel.endISO, b.id);

    const fee = totals(sel.plan.pricePaise, 0n).totalPaise;
    const deposit = sel.plan.depositPaise;
    const isDeposit = deposit != null && deposit > 0n && deposit < fee;
    return tx.booking.update({
      where: { id: b.id },
      data: {
        status: 'PAYMENT_PENDING',
        holdExpiresAt: new Date(Date.now() + HOLD_MINUTES * 60_000),
        feePaise: fee,
        amountDuePaise: isDeposit ? deposit : fee,
        isDeposit,
        endDate: dateOnly(sel.endISO),
      },
      include: { coursePlan: { include: { course: true } } },
    });
  });
  const order = await createBookingOrder(account, {
    id: booking.id,
    bookingNo: booking.bookingNo,
    amountDuePaise: booking.amountDuePaise,
    coursePlanId: booking.coursePlanId,
    startDate: booking.startDate,
    description: `${booking.coursePlan.course.name} — ${booking.coursePlan.title}${booking.isDeposit ? ' (deposit)' : ''} · ${booking.bookingNo}`,
  });
  await markAttempted(order.id);
  return { booking, order };
}

type CaptureOutcome =
  | { kind: 'review'; reason: string }
  | { kind: 'done'; order: PaymentOrder; after: () => Promise<void> };

/**
 * A captured payment for a booking (called inside the payment transaction, order row locked).
 * Confirms the booking, or holds the money while staff review it. Problems become a
 * "needs review" order — the money is never lost or applied twice.
 */
export async function applyBookingCapture(tx: Prisma.TransactionClient, order: PaymentOrder, pay: CapturedPaymentArgs): Promise<CaptureOutcome> {
  await tx.$queryRaw`SELECT "id" FROM "bookings" WHERE "id" = ${order.bookingId}::uuid FOR UPDATE`;
  const b = await tx.booking.findUnique({ where: { id: order.bookingId! }, include: { coursePlan: { include: { course: true } }, classTiming: true, account: true } });
  if (!b) return { kind: 'review', reason: 'the booking for this payment no longer exists' };
  if (b.paymentOrderId && b.paymentOrderId !== order.id) return { kind: 'review', reason: `booking ${b.bookingNo} was already paid by another payment` };
  if (b.status !== 'PAYMENT_PENDING' && b.status !== 'EXPIRED') {
    return { kind: 'review', reason: `booking ${b.bookingNo} is ${b.status.toLowerCase().replace('_', ' ')} (changed after payment started)` };
  }
  if (!consentOf(b).signed) return { kind: 'review', reason: `booking ${b.bookingNo} was not signed` };
  if (b.amountDuePaise !== order.amountPaise) return { kind: 'review', reason: `booking ${b.bookingNo} amount changed after payment started` };

  // The hold may have lapsed (slow UPI): still fine if a seat is free.
  if (b.classTiming && b.classTiming.capacity != null) {
    await lockTiming(tx, b.classTiming.id);
    const taken = await seatsTaken(tx, b.classTiming.id, toISODate(b.startDate), toISODate(b.endDate), b.id);
    if (taken >= b.classTiming.capacity) return { kind: 'review', reason: `the ${b.classTiming.label} batch filled up before the payment arrived (booking ${b.bookingNo})` };
  }

  if (b.reviewReasons.length) {
    const updated = await tx.paymentOrder.update({ where: { id: order.id }, data: { status: 'ON_HOLD', paidAt: new Date(), failureReason: null } });
    await tx.booking.update({
      where: { id: b.id },
      data: { status: 'UNDER_REVIEW', paymentOrderId: order.id, holdExpiresAt: null, reviewStartedAt: new Date() },
    });
    return {
      kind: 'done',
      order: updated,
      after: async () => {
        await notifyReviewers(
          b,
          `Booking to review: ${b.bookingNo}`,
          `${b.account.fullName} · ${b.coursePlan.course.name} — ${b.coursePlan.title}, starts ${toISODate(b.startDate)}. ` +
            `Check the ${b.reviewReasons.map((r) => REVIEW_LABEL[r] ?? r).join(' and ')}. Paid ${inr(order.amountPaise)}${b.isDeposit ? ' deposit' : ''} (held until approved).`,
        );
      },
    };
  }
  return confirmBookingTx(tx, b.id, order, pay, {});
}

/** Who reviews: a manager for certificates, a trainer for health-only reviews (admins see both). */
function reviewerRole(reasons: string[]): UserRole {
  return reasons.some((r) => r !== 'HEALTH') ? 'MANAGER' : 'TRAINER';
}

async function notifyReviewers(b: { id: string; reviewReasons: string[] }, title: string, body: string, role?: UserRole) {
  await notify({ type: 'CONSENT_PENDING', title, body, roleTarget: role ?? reviewerRole(b.reviewReasons), entity: 'booking', entityId: b.id }).catch((e) =>
    console.error('[bookings] notification failed', e),
  );
}

/**
 * Create the studio records for a booking: student (if new), enrolment in the batch,
 * invoice (balance due before the start for deposits), payment + receipt, and the
 * finalised consent form. Exactly once — the booking and order rows are locked.
 */
async function confirmBookingTx(
  tx: Prisma.TransactionClient,
  bookingId: string,
  order: PaymentOrder,
  pay: CapturedPaymentArgs,
  opts: { reviewerId?: string | null; note?: string | null; healthCleared?: boolean },
): Promise<CaptureOutcome> {
  const b = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { coursePlan: { include: { course: true } }, classTiming: true } });
  const plan = b.coursePlan;
  const course = plan.course;
  const consent = consentOf(b);
  const signed = consent.signed!;
  const health = consent.health!;
  const details = bookingDetailsSchema.parse(b.details);
  const startISO = toISODate(b.startDate);
  const endISO = toISODate(b.endDate);
  const isMinor = ageOn(details.dob, startISO) < 18;

  // Re-read the account under the lock: staff may have linked it since.
  const account = await tx.customerAccount.findUniqueOrThrow({ where: { id: b.accountId } });
  const studentFields = {
    dob: dateOnly(details.dob),
    gender: details.gender || undefined,
    address: details.address,
    emergencyContactName: details.emergencyContact.name,
    emergencyContactRelation: details.emergencyContact.relation,
    emergencyContactPhone: details.emergencyContact.phone,
    isMinor,
  };
  let studentId = account.studentId;
  if (!studentId) {
    const existing = await tx.student.findUnique({ where: { mobile: account.mobile } });
    if (existing) return { kind: 'review', reason: 'a studio record with this mobile exists but is not linked to the website account — link it on Website Logins first' };
    const created = await tx.student.create({
      data: { fullName: account.fullName, mobile: account.mobile, email: account.email, studentCode: await nextStudentCode(tx), ...studentFields },
    });
    studentId = created.id;
    await tx.customerAccount.update({ where: { id: account.id }, data: { studentId, linkedAt: new Date() } });
    await audit(tx, { action: 'ACCOUNT_STUDENT_CREATED_ONLINE', entity: 'customer_account', entityId: account.id, meta: { studentId, bookingNo: b.bookingNo } });
  } else {
    // The student just confirmed these details themselves, so they are the latest.
    await tx.student.update({ where: { id: studentId }, data: studentFields });
  }
  await lockStudent(tx, studentId);
  const clash = await findOverlappingEnrollment(tx, { studentId, courseId: plan.courseId, startISO, endISO });
  if (clash) return { kind: 'review', reason: overlapMessage(clash) };

  const note = `Booked online (${b.bookingNo})`;
  const enrollment = await tx.enrollment.create({
    data: {
      studentId,
      coursePlanId: plan.id,
      classTimingId: b.classTimingId,
      startDate: b.startDate,
      endDate: b.endDate,
      pricePaise: plan.pricePaise,
      discountPaise: 0n,
      notes: note,
    },
  });
  const dueDate = b.isDeposit ? [addDaysISO(startISO, -BALANCE_DUE_DAYS_BEFORE_START), today()].sort().at(-1)! : null;
  const invoice = await createInvoiceForEnrollment(tx, enrollment.id, 'ENROLLMENT', undefined, note, dueDate);
  if (b.feePaise == null || invoice.totalPaise !== b.feePaise) throw new HttpError(409, 'PLAN_PRICE_CHANGED');
  const recorded = await recordPaymentTx(tx, { ...pay, invoiceId: invoice.id });
  const student = await tx.student.findUniqueOrThrow({ where: { id: studentId } });

  const healthReview = opts.healthCleared ? 'CLEARED' : hasHealthToReview(health) ? 'PENDING' : 'NOT_NEEDED';
  const snapshot: StoredSnapshot = {
    healthOptions: signed.snapshot.healthOptions,
    clauses: signed.snapshot.clauses as StoredSnapshot['clauses'],
    title: signed.title,
    student: {
      fullName: student.fullName,
      studentCode: student.studentCode,
      mobile: student.mobile,
      email: student.email,
      isMinor,
      emergencyContactName: student.emergencyContactName,
      emergencyContactRelation: student.emergencyContactRelation,
      emergencyContactPhone: student.emergencyContactPhone,
    },
    period: { start: startISO, end: endISO },
    online: {
      healthNotes: health.notes,
      doctorClearance: health.doctorClearance ?? null,
      extraConsents: [DATA_PROCESSING_CONSENT_TEXT, REFUND_POLICY_ACK_TEXT],
    },
  };
  const signedAt = new Date(signed.at);
  const signedOn = dateOnly(businessDate(signedAt));
  const evidence: SignatureEvidence = {
    method: signed.signature.method,
    name: signed.signature.name,
    guardian: signed.guardian
      ? { name: signed.guardian.signature.name, relation: signed.guardian.relation, phone: signed.guardian.phone, method: signed.guardian.signature.method }
      : null,
    ip: signed.ip,
    userAgent: signed.userAgent,
    bookingNo: b.bookingNo,
  };
  const reviewedNow = healthReview === 'CLEARED';
  const form = await tx.consentForm.create({
    data: {
      studentId,
      enrollmentId: enrollment.id,
      templateVersion: signed.templateVersion,
      batchTimingLabel: b.classTiming?.label ?? (b.mode === 'ONLINE' ? 'Online' : null),
      formDate: signedOn,
      courseName: course.name,
      planTitle: plan.title,
      feePaise: recorded.invoice.totalPaise,
      amountPaidPaise: recorded.invoice.amountPaidPaise,
      balancePaise: recorded.invoice.totalPaise - recorded.invoice.amountPaidPaise,
      healthFlags: health.flags,
      healthOther: health.other || null,
      consentSafetyAck: true,
      studioPoliciesAck: true,
      codeOfConductAck: true,
      finalAck: true,
      clauseSnapshot: json(snapshot),
      studentSignatureUrl: signed.signature.method === 'DRAWN' ? signed.signature.image : null,
      studentSignedDate: signedOn,
      guardianSignatureUrl: signed.guardian?.signature.method === 'DRAWN' ? signed.guardian.signature.image : null,
      guardianSignedDate: signed.guardian ? signedOn : null,
      status: 'FINALIZED',
      finalizedAt: new Date(),
      finalizedById: opts.reviewerId ?? null,
      source: 'ONLINE',
      signedAt,
      signatureEvidence: json(evidence),
      dataProcessingAck: true,
      healthReview,
      healthReviewNote: reviewedNow ? (opts.note ?? null) : null,
      healthReviewedById: reviewedNow ? (opts.reviewerId ?? null) : null,
      healthReviewedAt: reviewedNow ? new Date() : null,
    },
  });

  const updatedOrder = await tx.paymentOrder.update({
    where: { id: order.id },
    data: { status: 'PAID', paymentId: recorded.payment.id, enrollmentId: enrollment.id, invoiceId: invoice.id, paidAt: order.paidAt ?? new Date(), failureReason: null },
  });
  await tx.booking.update({
    where: { id: b.id },
    data: {
      status: 'CONFIRMED',
      paymentOrderId: order.id,
      studentId,
      enrollmentId: enrollment.id,
      consentFormId: form.id,
      confirmedAt: new Date(),
      holdExpiresAt: null,
      offer: Prisma.DbNull,
    },
  });

  const balance = recorded.invoice.totalPaise - recorded.invoice.amountPaidPaise;
  const optIn = consent.agreements?.whatsappOptIn === true;
  return {
    kind: 'done',
    order: updatedOrder,
    after: async () => {
      await notify({
        type: 'PAYMENT_RECEIVED',
        title: `Online booking ${b.bookingNo}: ${course.name}`,
        body: `${student.fullName} · ${plan.title}${b.classTiming ? ` · ${b.classTiming.label}` : ''} from ${startISO} · paid ${inr(order.amountPaise)}${b.isDeposit ? ` deposit, ${inr(balance)} due by ${dueDate}` : ''}`,
        roleTarget: 'ADMIN',
        entity: 'enrollment',
        entityId: enrollment.id,
      });
      if (healthReview === 'PENDING') {
        await notify({
          type: 'CONSENT_PENDING',
          title: `Health note for the trainer: ${student.fullName}`,
          body: `${course.name}${b.classTiming ? ` · ${b.classTiming.label}` : ''} starts ${startISO}. They told us about a health condition — please read it on their form and adapt their practice.`,
          roleTarget: 'TRAINER',
          entity: 'consent_form',
          entityId: form.id,
        });
      }
      if (optIn) {
        await recordConsent({
          mobile: student.mobile,
          state: 'OPTED_IN',
          source: 'ONLINE_BOOKING',
          consentText: WHATSAPP_CONSENT_TEXT,
          studentId: student.id,
          accountId: account.id,
          ip: signed.ip,
        });
      }
      await notifyAdmission({
        enrollmentId: enrollment.id,
        studentId: student.id,
        studentName: student.fullName,
        mobile: student.mobile,
        courseLabel: `${course.name} (${plan.title})`,
        startDate: startISO,
      });
      await notifyPaymentReceived({
        paymentId: recorded.payment.id,
        studentId: student.id,
        studentName: student.fullName,
        mobile: student.mobile,
        amountRupees: pay.amountRupees,
        invoiceNo: invoice.invoiceNo,
        balanceRupees: rupees(balance),
      });
      await archiveConsentPdf(form.id);
    },
  };
}

// ───────────────────────── Staff review ─────────────────────────

async function heldPayment(tx: Tx, b: Booking) {
  if (!b.paymentOrderId) throw new HttpError(409, 'No payment was found for this booking');
  await tx.$queryRaw`SELECT "id" FROM "payment_orders" WHERE "id" = ${b.paymentOrderId}::uuid FOR UPDATE`;
  const order = await tx.paymentOrder.findUniqueOrThrow({ where: { id: b.paymentOrderId } });
  if (order.status !== 'ON_HOLD') throw new HttpError(409, `The payment for this booking is ${order.status.toLowerCase().replace('_', ' ')}`);
  const gp = await tx.gatewayPayment.findFirst({ where: { orderId: order.id, status: 'captured' }, orderBy: { createdAt: 'desc' } });
  if (!gp) throw new HttpError(409, 'The captured payment for this booking could not be found');
  if (gp.refundedPaise > 0n) throw new HttpError(409, 'The payment for this booking has been (partly) refunded');
  const args: CapturedPaymentArgs = {
    amountRupees: rupees(order.amountPaise),
    mode: methodToMode(gp.method),
    referenceNo: `Razorpay ${gp.gatewayPaymentId}`,
    idempotencyKey: `rzp:${gp.gatewayPaymentId}`,
    notes: `Paid online (${gp.method ?? 'Razorpay'})`,
  };
  return { order, gp, args };
}

async function lockUnderReview(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "bookings" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const b = await tx.booking.findUnique({ where: { id } });
  if (!b) throw new HttpError(404, 'Booking not found');
  if (b.status !== 'UNDER_REVIEW') throw new HttpError(409, `This booking is ${b.status.toLowerCase().replace('_', ' ')}, not waiting for review`);
  return b;
}

const sentence = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;

function runConfirm(work: () => Promise<CaptureOutcome & { kind: 'done' }>) {
  return work().then(
    (outcome) => {
      outcome.after().catch((e) => console.error('[bookings] post-confirmation steps failed', e));
      return outcome;
    },
    (err) => {
      if (err instanceof HttpError && err.message === 'PLAN_PRICE_CHANGED') {
        throw new HttpError(409, 'The course fee changed after the student paid. Offer the course at its new fee, or decline and refund.');
      }
      throw err;
    },
  );
}

/** Approve a booking under review: confirm it with the held payment. */
export async function approveBooking(id: string, staff: { id: string; role: UserRole }, note?: string | null) {
  await runConfirm(() =>
    prisma.$transaction(
      async (tx) => {
        const b = await lockUnderReview(tx, id);
        if (staff.role === 'TRAINER' && b.reviewReasons.some((r) => r !== 'HEALTH')) {
          throw new HttpError(403, 'A manager needs to check the certificate on this booking');
        }
        if (b.offer) throw new HttpError(409, 'Another course has been offered — wait for the student to answer, or decline the booking');
        const { order, args } = await heldPayment(tx, b);
        const outcome = await confirmBookingTx(tx, b.id, order, args, { reviewerId: staff.id, note, healthCleared: b.reviewReasons.includes('HEALTH') });
        if (outcome.kind === 'review') throw new HttpError(409, sentence(outcome.reason), { code: 'CANNOT_CONFIRM' });
        await tx.booking.update({ where: { id }, data: { reviewNote: note ?? null, reviewedById: staff.id, reviewedAt: new Date(), studentMessage: null } });
        await audit(tx, { userId: staff.id, action: 'BOOKING_APPROVED', entity: 'booking', entityId: id });
        return outcome;
      },
      { timeout: 20_000 },
    ),
  );
}

/** Ask the student for something (a clearer certificate, a doctor's note...). The booking stays under review. */
export async function requestInfo(id: string, staff: { id: string }, message: string) {
  await prisma.$transaction(async (tx) => {
    await lockUnderReview(tx, id);
    await tx.booking.update({ where: { id }, data: { studentMessage: message, infoRequestedAt: new Date(), studentReply: null, repliedAt: null } });
    await audit(tx, { userId: staff.id, action: 'BOOKING_INFO_REQUESTED', entity: 'booking', entityId: id });
  });
}

export async function replyToStudio(account: CustomerAccount, id: string, message: string) {
  const b = await ownBooking(account, id);
  if (b.status !== 'UNDER_REVIEW' || !b.infoRequestedAt) throw new HttpError(409, 'The studio has not asked you anything on this booking');
  await prisma.booking.update({ where: { id: b.id }, data: { studentReply: message, repliedAt: new Date() } });
  await notifyReviewers(b, `Reply on booking ${b.bookingNo}`, `${b.account.fullName}: ${message.slice(0, 200)}`);
}

/** Offer another course/batch instead. The student accepts (confirmed straight away) or takes a refund. */
export async function offerAlternative(id: string, staff: { id: string }, input: SelectionInput & { message: string }) {
  await prisma.$transaction(async (tx) => {
    const b = await lockUnderReview(tx, id);
    const { order } = await heldPayment(tx, b);
    const sel = await resolveSelection(tx, input, { staffOffer: true });
    const fee = totals(sel.plan.pricePaise, 0n).totalPaise;
    if (order.amountPaise > fee) {
      throw new HttpError(409, `That plan costs ${inr(fee)}, less than the ${inr(order.amountPaise)} already paid. Choose another plan, or decline and refund.`);
    }
    if (sel.timing?.capacity != null && (await seatsTaken(tx, sel.timing.id, sel.startISO, sel.endISO, b.id)) >= sel.timing.capacity) {
      throw new HttpError(409, `The ${sel.timing.label} batch is full`);
    }
    const offer: OfferData = {
      coursePlanId: sel.plan.id,
      classTimingId: sel.timing?.id ?? null,
      mode: sel.mode,
      startDate: sel.startISO,
      endDate: sel.endISO,
      feePaise: fee.toString(),
      message: input.message,
      offeredAt: new Date().toISOString(),
      offeredById: staff.id,
    };
    await tx.booking.update({ where: { id }, data: { offer: json(offer), studentMessage: input.message, reviewedById: staff.id, reviewedAt: new Date() } });
    await audit(tx, { userId: staff.id, action: 'BOOKING_ALTERNATIVE_OFFERED', entity: 'booking', entityId: id, meta: { coursePlanId: sel.plan.id } });
  });
}

/** The student's answer to an offered alternative. */
export async function respondToOffer(account: CustomerAccount, id: string, input: { accept: boolean; agreeOnline?: boolean }) {
  const b = await ownBooking(account, id);
  const offer = offerOf(b);
  if (b.status !== 'UNDER_REVIEW' || !offer) throw new HttpError(409, 'There is no offer to answer on this booking');
  if (!input.accept) {
    await refundHeldBooking(b.id, { userId: null, newStatus: 'CANCELLED', reason: 'The student declined the alternative course offered' });
    return;
  }
  await runConfirm(() =>
    prisma.$transaction(
      async (tx) => {
        const locked = await lockUnderReview(tx, id);
        const sel = await resolveSelection(
          tx,
          { coursePlanId: offer.coursePlanId, classTimingId: offer.classTimingId, startDate: offer.startDate, mode: offer.mode },
          { staffOffer: true },
        );
        const fee = totals(sel.plan.pricePaise, 0n).totalPaise;
        if (fee.toString() !== offer.feePaise) throw new HttpError(409, 'The fee for the offered course has changed — please contact the studio');
        const consent = consentOf(locked);
        if (sel.mode === 'ONLINE' && locked.mode !== 'ONLINE') {
          if (!input.agreeOnline) throw new HttpError(400, 'Please agree to the online class terms to accept this offer', { code: 'AGREE_ONLINE' });
          const tpl = await bookingTemplate(tx);
          consent.signed!.snapshot.clauses.online = tpl.clauses.online;
          consent.agreements = { ...consent.agreements!, online: true };
        }
        await assertSeat(tx, sel.timing, sel.startISO, sel.endISO, locked.id);
        const { order, args } = await heldPayment(tx, locked);
        await tx.booking.update({
          where: { id },
          data: {
            coursePlanId: sel.plan.id,
            classTimingId: sel.timing?.id ?? null,
            mode: sel.mode,
            startDate: dateOnly(sel.startISO),
            endDate: dateOnly(sel.endISO),
            feePaise: fee,
            isDeposit: order.amountPaise < fee,
            consent: json(consent),
          },
        });
        const outcome = await confirmBookingTx(tx, id, order, args, {
          reviewerId: offer.offeredById,
          healthCleared: locked.reviewReasons.includes('HEALTH'),
        });
        if (outcome.kind === 'review') throw new HttpError(409, 'Your booking could not be confirmed automatically. Please contact the studio.');
        await tx.booking.update({ where: { id }, data: { studentMessage: null } });
        await audit(tx, { action: 'BOOKING_ALTERNATIVE_ACCEPTED', entity: 'booking', entityId: id });
        return outcome;
      },
      { timeout: 20_000 },
    ),
  );
}

/** Decline (staff) or cancel (student) a paid booking under review: the full amount goes back. */
async function refundHeldBooking(id: string, args: { userId: string | null; newStatus: 'DECLINED' | 'CANCELLED'; reason: string; studentMessage?: string }) {
  const before = await prisma.booking.findUnique({ where: { id } });
  if (!before) throw new HttpError(404, 'Booking not found');
  // Flip first so two clicks cannot both refund; flipped back if the refund fails.
  const now = new Date();
  const flipped = await prisma.booking.updateMany({
    where: { id, status: 'UNDER_REVIEW' },
    data: {
      status: args.newStatus,
      cancelledAt: now,
      offer: Prisma.DbNull,
      ...(args.studentMessage !== undefined ? { studentMessage: args.studentMessage } : {}),
      ...(args.userId ? { reviewedById: args.userId, reviewedAt: now } : {}),
    },
  });
  if (!flipped.count) throw new HttpError(409, 'This booking is no longer waiting for review');
  try {
    const order = before.paymentOrderId ? await prisma.paymentOrder.findUnique({ where: { id: before.paymentOrderId } }) : null;
    const gp = order ? await prisma.gatewayPayment.findFirst({ where: { orderId: order.id, status: { in: ['captured', 'refunded'] } }, include: { refunds: true } }) : null;
    if (!order || !gp) throw new HttpError(409, 'The payment for this booking could not be found — refund it from Online Payments');
    const committed = gp.refunds.filter((r) => r.status !== 'FAILED').reduce((s, r) => s + r.amountPaise, 0n);
    const remaining = gp.amountPaise - committed;
    if (remaining > 0n) await initiateRefund({ gatewayPaymentId: gp.id, amountPaise: remaining, reason: args.reason.slice(0, 200), userId: args.userId });
    await prisma.paymentOrder.update({ where: { id: order.id }, data: { status: 'REFUNDED', failureReason: args.reason.slice(0, 300) } });
  } catch (err) {
    await prisma.booking.update({
      where: { id },
      data: { status: 'UNDER_REVIEW', cancelledAt: null, offer: before.offer ?? Prisma.DbNull, studentMessage: before.studentMessage, reviewedById: before.reviewedById, reviewedAt: before.reviewedAt },
    });
    throw err;
  }
  await audit(prisma, {
    userId: args.userId,
    action: args.newStatus === 'DECLINED' ? 'BOOKING_DECLINED' : 'BOOKING_CANCELLED_REFUNDED',
    entity: 'booking',
    entityId: id,
    meta: { reason: args.reason },
  });
}

export async function declineBooking(id: string, staff: { id: string }, reason: string) {
  await refundHeldBooking(id, { userId: staff.id, newStatus: 'DECLINED', reason, studentMessage: reason });
}

/** The student cancels. Before payment: simply cancelled. Under review: full refund. Confirmed: via the studio. */
export async function cancelBooking(account: CustomerAccount, id: string) {
  const b = await ownBooking(account, id);
  if (b.status === 'UNDER_REVIEW') {
    await refundHeldBooking(b.id, { userId: null, newStatus: 'CANCELLED', reason: 'Cancelled by the student before confirmation' });
    return;
  }
  if (b.status === 'CONFIRMED') {
    throw new HttpError(409, 'Your booking is confirmed. To cancel, please contact the studio — refunds follow the refund policy.', { code: 'CONTACT_STUDIO' });
  }
  if (b.status === 'CANCELLED' || b.status === 'DECLINED') return;
  // An order that is paid anyway afterwards lands in "needs review" for staff to refund.
  await prisma.booking.update({ where: { id: b.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), holdExpiresAt: null } });
}

// ───────────────────────── Job runner ─────────────────────────

/** Expire abandoned bookings; remind reviewers after 24h (4h if the course starts within a week); escalate after 48h. */
export async function runBookingJobs() {
  const now = Date.now();
  const drafts = await prisma.booking.updateMany({
    where: { status: 'DRAFT', updatedAt: { lt: new Date(now - DRAFT_TTL_DAYS * 86_400_000) } },
    data: { status: 'EXPIRED' },
  });
  // Unpaid a day after the hold ended (a late UPI payment can still confirm an expired booking).
  const holds = await prisma.booking.updateMany({
    where: { status: 'PAYMENT_PENDING', holdExpiresAt: { lt: new Date(now - 86_400_000) } },
    data: { status: 'EXPIRED', holdExpiresAt: null },
  });

  const todayStr = today();
  let reminded = 0;
  let escalated = 0;
  const waiting = await prisma.booking.findMany({
    where: { status: 'UNDER_REVIEW', reviewStartedAt: { not: null }, OR: [{ reviewRemindedAt: null }, { reviewEscalatedAt: null }] },
    include: { coursePlan: { include: { course: true } }, account: { select: { fullName: true } } },
    take: 100,
  });
  for (const b of waiting) {
    const hours = (now - b.reviewStartedAt!.getTime()) / 3_600_000;
    const daysToStart = diffDaysISO(toISODate(b.startDate), todayStr);
    const urgent = daysToStart <= 7;
    const what = `${b.account.fullName} · ${b.coursePlan.course.name}, starts ${toISODate(b.startDate)}${urgent ? ` (in ${Math.max(daysToStart, 0)} days — please review today)` : ''}`;
    if (!b.reviewEscalatedAt && hours >= REVIEW_ESCALATE_HOURS) {
      await notifyReviewers(b, `Overdue review: booking ${b.bookingNo}`, `${what}. Waiting ${Math.floor(hours)} hours.`, 'ADMIN');
      await prisma.booking.update({ where: { id: b.id }, data: { reviewEscalatedAt: new Date(), reviewRemindedAt: b.reviewRemindedAt ?? new Date() } });
      escalated++;
    } else if (!b.reviewRemindedAt && hours >= (urgent ? REVIEW_REMIND_HOURS_URGENT : REVIEW_REMIND_HOURS)) {
      await notifyReviewers(b, `Still waiting for review: booking ${b.bookingNo}`, `${what}.`);
      await prisma.booking.update({ where: { id: b.id }, data: { reviewRemindedAt: new Date() } });
      reminded++;
    }
  }
  return { expiredDrafts: drafts.count, expiredHolds: holds.count, reminded, escalated };
}
