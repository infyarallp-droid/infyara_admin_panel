import { Router } from 'express';
import { z } from 'zod';
import {
  bookingAgreementsSchema,
  bookingDetailsSchema,
  bookingHealthSchema,
  bookingSignSchema,
  bookingTrainingSchema,
  DATA_PROCESSING_CONSENT_TEXT,
  REFUND_POLICY_ACK_TEXT,
  WHATSAPP_CONSENT_TEXT,
} from '@moksha/shared';
import { prisma } from '../../lib/prisma.js';
import { env } from '../../lib/env.js';
import { asyncHandler, HttpError } from '../../lib/http.js';
import { clientIp, hit } from '../../lib/rateLimit.js';
import { requireCustomer } from '../../middleware/customerAuth.js';
import { buildConsentPdf, loadForm } from '../consent/consent.service.js';
import { presentOrder } from '../payments/payments.service.js';
import {
  addDocument,
  bookingInclude,
  bookingTemplate,
  cancelBooking,
  HOLD_MINUTES,
  ownBooking,
  prefillFor,
  presentBookingForStudent,
  removeDocument,
  replyToStudio,
  respondToOffer,
  saveSteps,
  signBooking,
  startBooking,
  startPayment,
  type FullBooking,
} from './bookings.service.js';

// The student's side of an online booking, called by the website's server for a
// signed-in visitor. Every lookup is scoped to req.customer.
export const accountBookingsRouter = Router();
accountBookingsRouter.use(requireCustomer);

const idOf = (v: string) => {
  const p = z.string().uuid().safeParse(v);
  if (!p.success) throw new HttpError(404, 'Booking not found');
  return p.data;
};

async function limit(key: string, max: number, windowMs: number) {
  if ((await hit(key, windowMs)) > max) throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.');
}

/** The booking, plus (while it can still be edited) the form wording and the details we already know. */
async function respond(b: FullBooking, extra: Record<string, unknown> = {}) {
  const booking = await presentBookingForStudent(b);
  const editable = b.status === 'DRAFT' || b.status === 'PAYMENT_PENDING';
  let form = null;
  if (editable) {
    const tpl = await bookingTemplate();
    form = {
      templateVersion: tpl.version,
      title: tpl.title,
      healthOptions: tpl.healthOptions,
      highRiskKeys: tpl.highRiskKeys,
      clauses: { ...tpl.clauses, online: b.mode === 'ONLINE' ? tpl.clauses.online : [] },
      texts: {
        dataProcessing: DATA_PROCESSING_CONSENT_TEXT,
        refundPolicy: REFUND_POLICY_ACK_TEXT,
        whatsapp: WHATSAPP_CONSENT_TEXT,
      },
      holdMinutes: HOLD_MINUTES,
    };
  }
  return { ok: true, booking, form, ...extra };
}

// GET /api/account/bookings — the account's bookings, newest first.
accountBookingsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const rows = await prisma.booking.findMany({
      where: { accountId: req.customer!.id, status: { notIn: ['EXPIRED'] } },
      include: bookingInclude,
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    res.json({ ok: true, bookings: await Promise.all(rows.map(presentBookingForStudent)) });
  }),
);

// POST /api/account/bookings — { coursePlanId, classTimingId?, startDate?, mode? }
accountBookingsRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    await limit(`booking-start:${req.customer!.id}`, 30, 10 * 60_000);
    const input = z
      .object({
        coursePlanId: z.string().uuid(),
        classTimingId: z.string().uuid().nullish(),
        startDate: z.string().max(20).nullish(),
        mode: z.enum(['STUDIO', 'ONLINE']).nullish(),
      })
      .parse(req.body);
    const created = await startBooking(req.customer!, input);
    const b = await ownBooking(req.customer!, created.id);
    res.status(201).json(await respond(b, { prefill: await prefillFor(req.customer!) }));
  }),
);

accountBookingsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const b = await ownBooking(req.customer!, idOf(req.params.id));
    const editable = b.status === 'DRAFT' || b.status === 'PAYMENT_PENDING';
    res.json(await respond(b, editable ? { prefill: await prefillFor(req.customer!) } : {}));
  }),
);

// PATCH /api/account/bookings/:id — save one or more steps.
accountBookingsRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        details: bookingDetailsSchema.optional(),
        health: bookingHealthSchema.optional(),
        agreements: bookingAgreementsSchema.optional(),
        training: bookingTrainingSchema.optional(),
      })
      .parse(req.body);
    const booking = await saveSteps(req.customer!, idOf(req.params.id), input);
    res.json(await respond(booking));
  }),
);

// POST /api/account/bookings/:id/documents — { kind, fileName?, dataUrl } (≤ 3 MB, photo or PDF)
accountBookingsRouter.post(
  '/:id/documents',
  asyncHandler(async (req, res) => {
    await limit(`booking-docs:${req.customer!.id}`, 20, 60 * 60_000);
    const input = z
      .object({ kind: z.enum(['CERTIFICATE', 'DOCTOR_NOTE']), fileName: z.string().max(200).optional(), dataUrl: z.string().max(4_500_000) })
      .parse(req.body);
    const doc = await addDocument(req.customer!, idOf(req.params.id), input);
    res.status(201).json({ ok: true, document: { id: doc.id, kind: doc.kind, fileName: doc.fileName, mimeType: doc.mimeType, sizeBytes: doc.sizeBytes, createdAt: doc.createdAt } });
  }),
);

accountBookingsRouter.delete(
  '/:id/documents/:docId',
  asyncHandler(async (req, res) => {
    await removeDocument(req.customer!, idOf(req.params.id), idOf(req.params.docId));
    res.json({ ok: true });
  }),
);

// POST /api/account/bookings/:id/sign — { signature, guardian? }
accountBookingsRouter.post(
  '/:id/sign',
  asyncHandler(async (req, res) => {
    const input = bookingSignSchema.parse(req.body);
    const b = await signBooking(req.customer!, idOf(req.params.id), input, {
      ip: clientIp(req),
      userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    });
    res.json(await respond(b));
  }),
);

// POST /api/account/bookings/:id/pay — holds the seat and opens a Razorpay order (amount decided here).
accountBookingsRouter.post(
  '/:id/pay',
  asyncHandler(async (req, res) => {
    await limit(`checkout:${req.customer!.id}`, 20, 10 * 60_000);
    const { order } = await startPayment(req.customer!, idOf(req.params.id));
    const b = await ownBooking(req.customer!, order.bookingId!);
    res.status(201).json(
      await respond(b, {
        order: presentOrder(order),
        checkout: { keyId: env.RAZORPAY_KEY_ID, name: req.customer!.fullName, mobile: req.customer!.mobile, email: req.customer!.email },
      }),
    );
  }),
);

accountBookingsRouter.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    await cancelBooking(req.customer!, id);
    res.json(await respond(await ownBooking(req.customer!, id)));
  }),
);

// POST /api/account/bookings/:id/reply — answer the studio's "please send…" message.
accountBookingsRouter.post(
  '/:id/reply',
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const { message } = z.object({ message: z.string().trim().min(2).max(1000) }).parse(req.body);
    await replyToStudio(req.customer!, id, message);
    res.json(await respond(await ownBooking(req.customer!, id)));
  }),
);

// POST /api/account/bookings/:id/offer — { accept, agreeOnline? } for another course offered by the studio.
accountBookingsRouter.post(
  '/:id/offer',
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const input = z.object({ accept: z.boolean(), agreeOnline: z.boolean().optional() }).parse(req.body);
    await respondToOffer(req.customer!, id, input);
    res.json(await respond(await ownBooking(req.customer!, id)));
  }),
);

// GET /api/account/bookings/:id/consent-pdf — the signed form, once the booking is confirmed.
accountBookingsRouter.get(
  '/:id/consent-pdf',
  asyncHandler(async (req, res) => {
    const b = await ownBooking(req.customer!, idOf(req.params.id));
    const form = b.consentFormId ? await loadForm(b.consentFormId) : null;
    if (!form) throw new HttpError(404, 'The signed form is available once your booking is confirmed');
    const pdf = await buildConsentPdf(form);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="consent-${b.bookingNo}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(pdf);
  }),
);
