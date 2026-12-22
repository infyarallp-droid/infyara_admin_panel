import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { asyncHandler, HttpError } from '../../lib/http.js';
import { today, toISODate } from '../../lib/dates.js';
import { isRazorpayConfigured } from '../../lib/razorpay.js';
import { totals } from '../billing/billing.service.js';
import { periodEnd } from '../enrollments/enrollments.service.js';
import { seatsTaken, timeLabel, timingDays } from './bookings.service.js';

// What a visitor can book for one programme: plans sold online (with fee and deposit),
// batches with seats left, and the course's booking rules. Read-only; no sign-in needed.
// Seats shown here are a guide — they are checked again (with a lock) when paying.
export const bookingPublicRouter = Router();

const DELIVERY: Record<string, string> = { OFFLINE: 'STUDIO', ONLINE: 'ONLINE', HYBRID: 'BOTH' };

bookingPublicRouter.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const slug = z.string().trim().min(1).max(120).regex(/^[a-z0-9-]+$/).safeParse(req.params.slug);
    if (!slug.success) throw new HttpError(404, 'Programme not found');
    const course = await prisma.course.findFirst({
      where: { slug: slug.data, isActive: true, isPublished: true },
      include: {
        plans: { where: { isActive: true, isOnlinePurchasable: true, pricePaise: { gt: 0n } }, orderBy: { pricePaise: 'asc' } },
        timings: { where: { isActive: true }, orderBy: { label: 'asc' } },
      },
    });
    if (!course) throw new HttpError(404, 'Programme not found');

    const todayStr = today();
    const shortest = course.plans[0];
    const batches = [];
    for (const t of course.timings) {
      const startsOn = t.startsOn ? toISODate(t.startsOn) : null;
      if (startsOn && startsOn < todayStr) continue; // a cohort that has already started
      let seatsLeft: number | null = null;
      if (t.capacity != null && shortest) {
        const from = startsOn ?? todayStr;
        seatsLeft = Math.max(0, t.capacity - (await seatsTaken(prisma, t.id, from, periodEnd(from, shortest))));
      }
      batches.push({
        id: t.id,
        label: t.label,
        days: timingDays(t),
        startTime: timeLabel(t.startTime),
        endTime: timeLabel(t.endTime),
        startsOn,
        seatsLeft,
        full: seatsLeft === 0,
      });
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      bookable: isRazorpayConfigured() && course.plans.length > 0,
      course: {
        id: course.id,
        slug: course.slug,
        name: course.name,
        category: course.category,
        mode: course.deliveryMode ? DELIVERY[course.deliveryMode] : 'STUDIO',
        requiresCertificate: course.requiresCertificate,
        minAge: course.minAge,
        summary: course.publicSummary,
      },
      plans: course.plans.map((p) => {
        const fee = totals(p.pricePaise, 0n);
        const deposit = p.depositPaise != null && p.depositPaise > 0n && p.depositPaise < fee.totalPaise ? p.depositPaise : null;
        return {
          id: p.id,
          title: p.title,
          durationType: p.durationType,
          durationValue: p.durationValue,
          sessionsPerWeek: p.sessionsPerWeek,
          pricePaise: p.pricePaise,
          taxPaise: fee.taxPaise,
          totalPaise: fee.totalPaise,
          depositPaise: deposit,
        };
      }),
      batches,
      /** Batches without a fixed start: any listed meeting day within this window. */
      startWindow: { from: todayStr, days: 90 },
    });
  }),
);
