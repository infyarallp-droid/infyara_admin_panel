import { Router } from 'express';
import { z } from 'zod';
import type { BookingStatus, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { asyncHandler, HttpError } from '../../lib/http.js';
import { toISODate } from '../../lib/dates.js';
import { getObject } from '../../lib/storage.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import {
  approveBooking,
  bookingInclude,
  bookingTemplate,
  declineBooking,
  offerAlternative,
  presentBookingForStudent,
  requestInfo,
  type BookingConsentData,
  type FullBooking,
} from './bookings.service.js';

// Staff side of online bookings: the list, the review queue and its decisions.
export const bookingsRouter = Router();
bookingsRouter.use(requireAuth);

// Booking details include health answers, so accountants (who see money in Online Payments) are left out.
const view = requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'FRONT_DESK', 'TRAINER');
// Trainers may approve health-only reviews (checked again in the service); certificates need a manager.
const review = requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TRAINER');
// Declining refunds money; offering another course changes what is bought.
const decide = requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER');

const STATUSES = ['DRAFT', 'PAYMENT_PENDING', 'UNDER_REVIEW', 'CONFIRMED', 'DECLINED', 'CANCELLED', 'EXPIRED'] as const;
const idOf = (v: string, what = 'Booking') => {
  const p = z.string().uuid().safeParse(v);
  if (!p.success) throw new HttpError(404, `${what} not found`);
  return p.data;
};

/** Unfinished bookings shown for follow-up: still open or expired in the last 30 days. */
const UNFINISHED_DAYS = 30;
const unfinishedWhere = (): Prisma.BookingWhereInput => ({
  status: { in: ['DRAFT', 'EXPIRED'] },
  updatedAt: { gte: new Date(Date.now() - UNFINISHED_DAYS * 86_400_000) },
});

/** The step a student stopped at, so the front desk knows what to help with. */
function stoppedAt(b: FullBooking): 'DETAILS' | 'HEALTH' | 'TRAINING' | 'SIGN' | 'PAY' {
  const consent = (b.consent ?? {}) as unknown as BookingConsentData;
  if (!b.details) return 'DETAILS';
  if (!consent.health) return 'HEALTH';
  if (b.coursePlan.course.category === 'TEACHER_TRAINING' && !b.trainingAnswers) return 'TRAINING';
  if (!consent.signed) return 'SIGN';
  return 'PAY';
}

function listRow(b: FullBooking) {
  return {
    id: b.id,
    bookingNo: b.bookingNo,
    status: b.status,
    mode: b.mode,
    account: b.account,
    course: b.coursePlan.course.name,
    category: b.coursePlan.course.category,
    plan: b.coursePlan.title,
    batch: b.classTiming?.label ?? null,
    startDate: toISODate(b.startDate),
    amountDuePaise: b.amountDuePaise,
    feePaise: b.feePaise,
    isDeposit: b.isDeposit,
    reviewReasons: b.reviewReasons,
    reviewStartedAt: b.reviewStartedAt,
    infoRequestedAt: b.infoRequestedAt,
    repliedAt: b.repliedAt,
    hasOffer: !!b.offer,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
    confirmedAt: b.confirmedAt,
    stoppedAt: b.status === 'DRAFT' || b.status === 'EXPIRED' ? stoppedAt(b) : null,
  };
}

// GET /api/bookings?status=&q=&page= — status=REVIEW is the review queue; status=UNFINISHED lists
// bookings started but not paid (last 30 days), for the front desk to call.
bookingsRouter.get(
  '/',
  view,
  asyncHandler(async (req, res) => {
    const q = z
      .object({
        status: z.enum([...STATUSES, 'REVIEW', 'UNFINISHED']).optional(),
        q: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(25),
      })
      .parse(req.query);
    const where: Prisma.BookingWhereInput = {
      ...(q.status === 'REVIEW'
        ? { status: 'UNDER_REVIEW' }
        : q.status === 'UNFINISHED'
          ? unfinishedWhere()
          : q.status
            ? { status: q.status as BookingStatus }
            : { status: { notIn: ['DRAFT', 'EXPIRED'] } }),
      ...(q.q
        ? {
            OR: [
              { bookingNo: { contains: q.q, mode: 'insensitive' } },
              { account: { fullName: { contains: q.q, mode: 'insensitive' } } },
              { account: { mobile: { contains: q.q } } },
              { coursePlan: { course: { name: { contains: q.q, mode: 'insensitive' } } } },
            ],
          }
        : {}),
    };
    const [total, rows, counts, unfinished] = await Promise.all([
      prisma.booking.count({ where }),
      prisma.booking.findMany({
        where,
        include: bookingInclude,
        // The review queue shows the longest-waiting first.
        // Unfinished: the most recently active first (the warmest to call).
        orderBy: q.status === 'REVIEW' ? { reviewStartedAt: 'asc' } : q.status === 'UNFINISHED' ? { updatedAt: 'desc' } : { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.booking.groupBy({ by: ['status'], _count: true }),
      prisma.booking.count({ where: unfinishedWhere() }),
    ]);
    // An unfinished booking whose student has since booked the same class needs no call.
    const unfinishedRows = rows.filter((b) => b.status === 'DRAFT' || b.status === 'EXPIRED');
    const later = unfinishedRows.length
      ? await prisma.booking.findMany({
          where: { accountId: { in: [...new Set(unfinishedRows.map((b) => b.accountId))] }, status: { in: ['UNDER_REVIEW', 'CONFIRMED'] } },
          select: { accountId: true, createdAt: true, coursePlan: { select: { courseId: true } } },
        })
      : [];
    const bookedSince = (b: FullBooking) =>
      later.some((o) => o.accountId === b.accountId && o.coursePlan.courseId === b.coursePlan.courseId && o.createdAt > b.createdAt);
    res.json({
      ok: true,
      total,
      page: q.page,
      pageSize: q.pageSize,
      bookings: rows.map((b) => ({ ...listRow(b), ...(b.status === 'DRAFT' || b.status === 'EXPIRED' ? { bookedSince: bookedSince(b) } : {}) })),
      counts: { ...Object.fromEntries(counts.map((c) => [c.status, c._count])), UNFINISHED: unfinished },
    });
  }),
);

// GET /api/bookings/:id — everything staff need to decide, including the health answers.
bookingsRouter.get(
  '/:id',
  view,
  asyncHandler(async (req, res) => {
    const b = await prisma.booking.findUnique({ where: { id: idOf(req.params.id) }, include: bookingInclude });
    if (!b) throw new HttpError(404, 'Booking not found');
    const consent = (b.consent ?? {}) as unknown as BookingConsentData;
    const order = b.paymentOrderId
      ? await prisma.paymentOrder.findUnique({ where: { id: b.paymentOrderId }, include: { transactions: { include: { refunds: true } } } })
      : await prisma.paymentOrder.findFirst({ where: { bookingId: b.id }, orderBy: { createdAt: 'desc' }, include: { transactions: { include: { refunds: true } } } });
    const tpl = await bookingTemplate().catch(() => null);
    const labels = Object.fromEntries((consent.signed?.snapshot.healthOptions ?? tpl?.healthOptions ?? []).map((o) => [o.key, o.label]));
    const reviewer = b.reviewedById ? await prisma.user.findUnique({ where: { id: b.reviewedById }, select: { id: true, name: true } }) : null;
    res.json({
      ok: true,
      booking: {
        ...(await presentBookingForStudent(b)),
        account: b.account,
        reviewReasons: b.reviewReasons,
        reviewNote: b.reviewNote,
        reviewStartedAt: b.reviewStartedAt,
        reviewedAt: b.reviewedAt,
        reviewedBy: reviewer,
        leadId: b.leadId,
        studentId: b.studentId,
        enrollmentId: b.enrollmentId,
        consentFormId: b.consentFormId,
        healthLabels: labels,
        highRisk: tpl ? Object.keys(consent.health?.flags ?? {}).filter((k) => consent.health!.flags[k] && tpl.highRiskKeys.includes(k)) : [],
        signature: consent.signed
          ? { at: consent.signed.at, method: consent.signed.signature.method, name: consent.signed.signature.name, guardian: consent.signed.guardian ? { name: consent.signed.guardian.signature.name, relation: consent.signed.guardian.relation, phone: consent.signed.guardian.phone } : null, ip: consent.signed.ip }
          : null,
      },
      payment: order
        ? {
            id: order.id,
            status: order.status,
            amountPaise: order.amountPaise,
            paidAt: order.paidAt,
            failureReason: order.failureReason,
            transactions: order.transactions.map((t) => ({
              id: t.id,
              gatewayPaymentId: t.gatewayPaymentId,
              status: t.status,
              method: t.method,
              amountPaise: t.amountPaise,
              refundedPaise: t.refundedPaise,
              refunds: t.refunds.map((r) => ({ id: r.id, amountPaise: r.amountPaise, status: r.status, createdAt: r.createdAt })),
            })),
          }
        : null,
    });
  }),
);

// GET /api/bookings/:id/documents/:docId/file — served only to signed-in staff.
bookingsRouter.get(
  '/:id/documents/:docId/file',
  view,
  asyncHandler(async (req, res) => {
    const doc = await prisma.bookingDocument.findFirst({ where: { id: idOf(req.params.docId, 'File'), bookingId: idOf(req.params.id) } });
    if (!doc) throw new HttpError(404, 'File not found');
    let data: Buffer;
    try {
      data = await getObject(doc.fileKey);
    } catch {
      throw new HttpError(404, 'The stored file could not be found');
    }
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${(doc.fileName ?? doc.kind.toLowerCase()).replace(/[^\w.\- ]+/g, '_')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(data);
  }),
);

bookingsRouter.post(
  '/:id/approve',
  review,
  asyncHandler(async (req, res) => {
    const { note } = z.object({ note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
    await approveBooking(idOf(req.params.id), { id: req.user!.sub, role: req.user!.role }, note || null);
    res.json({ ok: true });
  }),
);

bookingsRouter.post(
  '/:id/request-info',
  review,
  asyncHandler(async (req, res) => {
    const { message } = z.object({ message: z.string().trim().min(5, 'Say what you need from the student').max(1000) }).parse(req.body);
    await requestInfo(idOf(req.params.id), { id: req.user!.sub }, message);
    res.json({ ok: true });
  }),
);

bookingsRouter.post(
  '/:id/offer',
  decide,
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        coursePlanId: z.string().uuid(),
        classTimingId: z.string().uuid().nullish(),
        startDate: z.string().max(20).nullish(),
        mode: z.enum(['STUDIO', 'ONLINE']).nullish(),
        message: z.string().trim().min(5, 'Tell the student why you are suggesting this').max(1000),
      })
      .parse(req.body);
    await offerAlternative(idOf(req.params.id), { id: req.user!.sub }, input);
    res.json({ ok: true });
  }),
);

bookingsRouter.post(
  '/:id/decline',
  decide,
  asyncHandler(async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(5, 'Give the reason — the student will see it').max(1000) }).parse(req.body);
    await declineBooking(idOf(req.params.id), { id: req.user!.sub }, reason);
    res.json({ ok: true });
  }),
);
