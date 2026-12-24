import { Router, type Request } from 'express';
import { z } from 'zod';
import { mediaUrlSchema } from '@moksha/shared';
import { prisma } from '../../lib/prisma.js';
import { asyncHandler, HttpError } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { addDaysISO, dateOnly, today, toISODate } from '../../lib/dates.js';
import { revalidateWebsite } from '../../lib/revalidate.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { toPaise } from '../billing/billing.service.js';
import { HEALTH_ROLES, hasHealthNote, healthSummaries } from '../consent/health.js';
import {
  classInclude,
  DAY_ORDER,
  missingFor,
  presentClass,
  priceName,
  statusOf,
  timeName,
  timeValue,
  uniqueSlug,
  type ClassStatus,
} from './classes.service.js';

// Admin "Classes" page: create a class with its prices and class times in one go,
// put it on the website with one status, and edit everything in one place.
// Managers can do all of it (refunds stay with admins, on Online Payments).
export const classesRouter = Router();
classesRouter.use(requireAuth);
const manage = requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER');

const idOf = (v: string, what = 'Class') => {
  const p = z.string().uuid().safeParse(v);
  if (!p.success) throw new HttpError(404, `${what} not found`);
  return p.data;
};
const log = (req: Request, action: string, entityId: string, meta?: Record<string, unknown>) =>
  audit(prisma, { userId: req.user!.sub, action, entity: 'course', entityId, meta: meta as never });

const loadClass = async (id: string) => {
  const c = await prisma.course.findUnique({ where: { id }, include: classInclude });
  if (!c) throw new HttpError(404, 'Class not found');
  return c;
};

/** Refresh the website when a change can be seen there; returns what happened (for the "live in seconds" message). */
async function refreshIfPublic(c: { isPublished: boolean }, reason: string, wasPublic = false) {
  return c.isPublished || wasPublic ? revalidateWebsite(reason) : undefined;
}

// ───────────────────────── Input shapes ─────────────────────────

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 07:00');
const day = z.enum(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-11');

const priceInput = z.object({
  durationType: z.enum(['MONTH_1', 'MONTH_3', 'MONTH_12', 'HRS_200', 'HRS_300', 'HRS_600', 'CUSTOM']),
  /** Days, for "Set number of days". */
  durationValue: z.number().int().positive().max(3650).optional(),
  priceRupees: z.number().positive('Enter the fee').max(10_000_000),
  /** Optional own name; otherwise "1 month", "200 hours"… */
  name: z.string().trim().max(60).optional(),
});

const timeInput = z
  .object({
    days: z.array(day).min(1, 'Choose at least one day'),
    startTime: time.nullable().optional(),
    endTime: time.nullable().optional(),
    /** Seats; empty = no limit. */
    seats: z.number().int().positive().max(1000).nullable().optional(),
    /** Teacher training: everyone in this group starts together on this date. */
    startsOn: isoDate.nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.startTime && v.endTime && v.endTime <= v.startTime) ctx.addIssue({ code: 'custom', path: ['endTime'], message: 'The end time must be after the start time' });
    if (v.endTime && !v.startTime) ctx.addIssue({ code: 'custom', path: ['startTime'], message: 'Add the start time too' });
  });

const websiteInput = z.object({
  description: z.string().trim().max(500).optional(),
  forWhom: z.string().trim().max(300).optional(),
  imageUrl: mediaUrlSchema.nullable().optional(),
  minAge: z.number().int().min(1).max(100).nullable().optional(),
});

const basicsInput = z.object({
  name: z.string().trim().min(2, 'Enter the class name').max(100),
  type: z.enum(['REGULAR', 'TEACHER_TRAINING']),
  discipline: z.enum(['YOGA', 'PILATES', 'DANCE']),
  where: z.enum(['OFFLINE', 'ONLINE', 'HYBRID']),
});

/** Deposit for every price of the class, or null for full payment. */
const depositInput = z.number().positive().max(10_000_000).nullable().optional();

function planData(p: z.infer<typeof priceInput>) {
  if (p.durationType === 'CUSTOM' && !p.durationValue) throw new HttpError(400, 'Enter the number of days');
  return {
    title: p.name || priceName(p.durationType, p.durationValue),
    durationType: p.durationType,
    durationValue: p.durationType === 'CUSTOM' ? p.durationValue : null,
    pricePaise: toPaise(p.priceRupees, 'Fee'),
  };
}

function timingData(t: z.infer<typeof timeInput>) {
  return {
    label: timeName({ days: t.days, startTime: t.startTime ?? null, endTime: t.endTime ?? null, startsOn: t.startsOn ?? null }),
    days: DAY_ORDER.filter((d) => (t.days as string[]).includes(d)),
    startTime: timeValue(t.startTime) ?? null,
    endTime: timeValue(t.endTime) ?? null,
    capacity: t.seats ?? null,
    startsOn: t.startsOn ? dateOnly(t.startsOn) : null,
  };
}

function checkDeposit(depositPaise: bigint | null, prices: bigint[]) {
  if (depositPaise != null && prices.some((p) => depositPaise >= p)) {
    throw new HttpError(400, 'The deposit must be less than every price of this class');
  }
}

async function assertUniqueName(name: string, exceptId?: string) {
  const clash = await prisma.course.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
  if (clash) throw new HttpError(409, `There is already a class called "${clash.name}"`);
}

// ───────────────────────── List ─────────────────────────

classesRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const courses = await prisma.course.findMany({ include: classInclude, orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }] });
    const classes = [];
    for (const c of courses) classes.push(await presentClass(prisma, c));
    res.json({ ok: true, classes });
  }),
);

// GET /api/classes/:id/students — who is coming: current and upcoming students per class time, with
// what they told us about their health, so the instructor can adapt the practice. Not for accountants.
classesRouter.get(
  '/:id/students',
  requireRole(...HEALTH_ROLES),
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const course = await prisma.course.findUnique({ where: { id }, include: { timings: true } });
    if (!course) throw new HttpError(404, 'Class not found');
    const todayStr = today();
    const enrollments = await prisma.enrollment.findMany({
      where: { coursePlan: { courseId: id }, status: 'ACTIVE', endDate: { gte: dateOnly(todayStr) } },
      include: { student: { select: { id: true, fullName: true, mobile: true, status: true } }, coursePlan: { select: { title: true } } },
      orderBy: { startDate: 'asc' },
    });
    const health = await healthSummaries([...new Set(enrollments.map((e) => e.studentId))]);
    const recentFrom = addDaysISO(todayStr, -14);
    const rows = enrollments.map((e) => {
      const start = toISODate(e.startDate);
      return {
        enrollmentId: e.id,
        timeId: e.classTimingId,
        student: e.student,
        plan: e.coursePlan.title,
        startDate: start,
        endDate: toISODate(e.endDate),
        /** Started in the last two weeks, or starting soon: someone the instructor may not know yet. */
        isNew: start >= recentFrom,
        health: health.get(e.studentId) ?? null,
      };
    });
    // Students with something to tell first, then by name.
    rows.sort((a, b) => Number(hasHealthNote(b.health)) - Number(hasHealthNote(a.health)) || a.student.fullName.localeCompare(b.student.fullName));
    const groups = [
      ...course.timings
        .filter((t) => rows.some((r) => r.timeId === t.id))
        .map((t) => ({ timeId: t.id as string | null, name: t.label, students: rows.filter((r) => r.timeId === t.id) })),
      ...(rows.some((r) => !r.timeId || !course.timings.some((t) => t.id === r.timeId))
        ? [{ timeId: null, name: 'No class time chosen', students: rows.filter((r) => !r.timeId || !course.timings.some((t) => t.id === r.timeId)) }]
        : []),
    ];
    res.json({ ok: true, class: { id: course.id, name: course.name }, total: rows.length, withHealthNotes: rows.filter((r) => hasHealthNote(r.health)).length, groups });
  }),
);

// The order classes appear in on the website (registered before "/:id" so "order" is not read as an id).
classesRouter.put(
  '/order',
  manage,
  asyncHandler(async (req, res) => {
    const { ids } = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).parse(req.body);
    await prisma.$transaction(ids.map((id, i) => prisma.course.update({ where: { id }, data: { displayOrder: (i + 1) * 10 } })));
    await audit(prisma, { userId: req.user!.sub, action: 'CLASS_ORDER', entity: 'course', meta: { count: ids.length } });
    res.json({ ok: true, website: await revalidateWebsite('classes:order') });
  }),
);

// ───────────────────────── Add a class (all four steps at once) ─────────────────────────

classesRouter.post(
  '/',
  manage,
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        ...basicsInput.shape,
        prices: z.array(priceInput).max(10).default([]),
        depositRupees: depositInput,
        times: z.array(timeInput).max(20).default([]),
        website: websiteInput.default({}),
        /** true = "Put on website", false = "Save as draft". */
        goLive: z.boolean().default(false),
      })
      .parse(req.body);
    await assertUniqueName(input.name);
    const plans = input.prices.map(planData);
    const depositPaise = input.depositRupees != null ? toPaise(input.depositRupees, 'Deposit') : null;
    checkDeposit(depositPaise, plans.map((p) => p.pricePaise));
    for (const t of input.times) if (t.startsOn && t.startsOn < today()) throw new HttpError(400, 'A group cannot start in the past');

    const created = await prisma.$transaction(async (tx) => {
      const last = await tx.course.aggregate({ _max: { displayOrder: true } });
      const course = await tx.course.create({
        data: {
          name: input.name,
          category: input.type,
          discipline: input.discipline,
          deliveryMode: input.where,
          isActive: true,
          isPublished: false,
          slug: await uniqueSlug(tx, input.name),
          publicSummary: input.website.description || null,
          publicForWhom: input.website.forWhom || null,
          imageUrl: input.website.imageUrl ?? null,
          minAge: input.website.minAge ?? null,
          displayOrder: (last._max.displayOrder ?? 0) + 10,
          plans: { create: plans.map((p) => ({ ...p, depositPaise })) },
          timings: { create: input.times.map(timingData) },
        },
        include: classInclude,
      });
      if (input.goLive) {
        const missing = missingFor(course, 'LIVE');
        if (missing.length) throw new HttpError(400, `Before it can go on the website: ${missing.join(', ').toLowerCase()}.`, { missing });
        await tx.course.update({ where: { id: course.id }, data: { isPublished: true } });
        await tx.coursePlan.updateMany({ where: { courseId: course.id, isActive: true, pricePaise: { gt: 0n } }, data: { isOnlinePurchasable: true } });
      }
      return course;
    });
    await log(req, 'CLASS_CREATED', created.id, { goLive: input.goLive });
    const c = await loadClass(created.id);
    res.status(201).json({ ok: true, class: await presentClass(prisma, c), website: await refreshIfPublic(c, 'classes:create') });
  }),
);

// ───────────────────────── Status ─────────────────────────

classesRouter.put(
  '/:id/status',
  manage,
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const { status } = z.object({ status: z.enum(['DRAFT', 'LIVE', 'PAUSED', 'CLOSED']) }).parse(req.body);
    const c = await loadClass(id);
    const wasPublic = c.isPublished;
    if (status === 'LIVE' || status === 'PAUSED') {
      const missing = missingFor(c, status);
      if (missing.length) throw new HttpError(400, `Before it can go on the website: ${missing.join(', ').toLowerCase()}.`, { missing });
    }
    await prisma.$transaction(async (tx) => {
      await tx.course.update({
        where: { id },
        data: {
          isActive: status !== 'CLOSED',
          isPublished: status === 'LIVE' || status === 'PAUSED',
          ...(c.slug ? {} : { slug: await uniqueSlug(tx, c.name, id) }),
        },
      });
      await tx.coursePlan.updateMany({
        where: { courseId: id },
        data: { isOnlinePurchasable: false },
      });
      if (status === 'LIVE') {
        await tx.coursePlan.updateMany({ where: { courseId: id, isActive: true, pricePaise: { gt: 0n } }, data: { isOnlinePurchasable: true } });
      }
    });
    await log(req, 'CLASS_STATUS', id, { from: statusOf(c), to: status });
    const updated = await loadClass(id);
    res.json({ ok: true, class: await presentClass(prisma, updated), website: await refreshIfPublic(updated, 'classes:status', wasPublic) });
  }),
);

// ───────────────────────── Edit the class ─────────────────────────

classesRouter.put(
  '/:id',
  manage,
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const input = basicsInput
      .partial()
      .merge(websiteInput)
      .extend({
        webAddress: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and dashes').max(100).optional(),
        depositRupees: depositInput,
      })
      .parse(req.body);
    const c = await loadClass(id);
    // A class on the website must keep its description.
    if (c.isPublished && input.description !== undefined && !input.description) {
      throw new HttpError(400, 'This class is on the website, so it needs a short description.');
    }
    if (input.name) await assertUniqueName(input.name, id);
    if (input.webAddress && input.webAddress !== c.slug) {
      const taken = await prisma.course.findFirst({ where: { slug: input.webAddress, id: { not: id } } });
      if (taken) throw new HttpError(409, `That web address is used by "${taken.name}"`);
    }
    if (input.depositRupees !== undefined) {
      const depositPaise = input.depositRupees === null ? null : toPaise(input.depositRupees, 'Deposit');
      checkDeposit(depositPaise, c.plans.filter((p) => p.isActive).map((p) => p.pricePaise));
      await prisma.coursePlan.updateMany({ where: { courseId: id, isActive: true }, data: { depositPaise } });
    }
    await prisma.course.update({
      where: { id },
      data: {
        name: input.name,
        category: input.type,
        discipline: input.discipline,
        deliveryMode: input.where,
        slug: input.webAddress,
        publicSummary: input.description !== undefined ? input.description || null : undefined,
        publicForWhom: input.forWhom !== undefined ? input.forWhom || null : undefined,
        imageUrl: input.imageUrl,
        minAge: input.minAge,
      },
    });
    const updated = await loadClass(id);
    await log(req, 'CLASS_UPDATED', id);
    res.json({ ok: true, class: await presentClass(prisma, updated), website: await refreshIfPublic(updated, 'classes:update') });
  }),
);

// ───────────────────────── Prices ─────────────────────────

classesRouter.post(
  '/:id/prices',
  manage,
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const data = planData(priceInput.parse(req.body));
    const c = await loadClass(id);
    const active = c.plans.filter((p) => p.isActive);
    if (active.some((p) => p.title.toLowerCase() === data.title.toLowerCase())) throw new HttpError(409, `This class already has a "${data.title}" price`);
    // New prices follow the class: same deposit, and bookable at once if the class is live.
    const depositPaise = active[0]?.depositPaise ?? null;
    checkDeposit(depositPaise, [data.pricePaise]);
    await prisma.coursePlan.create({ data: { ...data, courseId: id, depositPaise, isOnlinePurchasable: statusOf(c) === 'LIVE' } });
    await log(req, 'CLASS_PRICE_ADDED', id, { title: data.title });
    const updated = await loadClass(id);
    res.status(201).json({ ok: true, class: await presentClass(prisma, updated), website: await refreshIfPublic(updated, 'classes:price') });
  }),
);

classesRouter.put(
  '/prices/:priceId',
  manage,
  asyncHandler(async (req, res) => {
    const priceId = idOf(req.params.priceId, 'Price');
    const data = planData(priceInput.parse(req.body));
    const plan = await prisma.coursePlan.findUnique({ where: { id: priceId } });
    if (!plan) throw new HttpError(404, 'Price not found');
    checkDeposit(plan.depositPaise, [data.pricePaise]);
    await prisma.coursePlan.update({ where: { id: priceId }, data });
    await log(req, 'CLASS_PRICE_UPDATED', plan.courseId, { priceId });
    const updated = await loadClass(plan.courseId);
    res.json({ ok: true, class: await presentClass(prisma, updated), website: await refreshIfPublic(updated, 'classes:price') });
  }),
);

classesRouter.delete(
  '/prices/:priceId',
  manage,
  asyncHandler(async (req, res) => {
    const priceId = idOf(req.params.priceId, 'Price');
    const plan = await prisma.coursePlan.findUnique({ where: { id: priceId } });
    if (!plan) throw new HttpError(404, 'Price not found');
    const used = (await prisma.enrollment.count({ where: { coursePlanId: priceId } })) + (await prisma.booking.count({ where: { coursePlanId: priceId } }));
    // Prices students already paid stay in their records; they are only hidden from new bookings.
    if (used) await prisma.coursePlan.update({ where: { id: priceId }, data: { isActive: false, isOnlinePurchasable: false } });
    else await prisma.coursePlan.delete({ where: { id: priceId } });
    // Removing the last price of a live class leaves it on the website with "Ask us" instead of "Book".
    await log(req, 'CLASS_PRICE_REMOVED', plan.courseId, { priceId });
    const after = await loadClass(plan.courseId);
    res.json({ ok: true, class: await presentClass(prisma, after), website: await refreshIfPublic(after, 'classes:price') });
  }),
);

// ───────────────────────── Class times / groups ─────────────────────────

classesRouter.post(
  '/:id/times',
  manage,
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const input = timeInput.parse(req.body);
    if (input.startsOn && input.startsOn < today()) throw new HttpError(400, 'A group cannot start in the past');
    await loadClass(id);
    await prisma.classTiming.create({ data: { ...timingData(input), courseId: id } });
    await log(req, 'CLASS_TIME_ADDED', id);
    const updated = await loadClass(id);
    res.status(201).json({ ok: true, class: await presentClass(prisma, updated), website: await refreshIfPublic(updated, 'classes:time') });
  }),
);

classesRouter.put(
  '/times/:timeId',
  manage,
  asyncHandler(async (req, res) => {
    const timeId = idOf(req.params.timeId, 'Class time');
    const input = timeInput.parse(req.body);
    const t = await prisma.classTiming.findUnique({ where: { id: timeId } });
    if (!t || !t.courseId) throw new HttpError(404, 'Class time not found');
    await prisma.classTiming.update({ where: { id: timeId }, data: timingData(input) });
    await log(req, 'CLASS_TIME_UPDATED', t.courseId, { timeId });
    const updated = await loadClass(t.courseId);
    res.json({ ok: true, class: await presentClass(prisma, updated), website: await refreshIfPublic(updated, 'classes:time') });
  }),
);

classesRouter.delete(
  '/times/:timeId',
  manage,
  asyncHandler(async (req, res) => {
    const timeId = idOf(req.params.timeId, 'Class time');
    const t = await prisma.classTiming.findUnique({ where: { id: timeId } });
    if (!t || !t.courseId) throw new HttpError(404, 'Class time not found');
    // Students already in it keep their place; it is only hidden from new bookings.
    await prisma.classTiming.update({ where: { id: timeId }, data: { isActive: false } });
    await log(req, 'CLASS_TIME_REMOVED', t.courseId, { timeId });
    const updated = await loadClass(t.courseId);
    res.json({ ok: true, class: await presentClass(prisma, updated), website: await refreshIfPublic(updated, 'classes:time') });
  }),
);

// ───────────────────────── Copy, order ─────────────────────────

classesRouter.post(
  '/:id/copy',
  manage,
  asyncHandler(async (req, res) => {
    const id = idOf(req.params.id);
    const { name } = z.object({ name: z.string().trim().min(2).max(100).optional() }).parse(req.body ?? {});
    const c = await loadClass(id);
    let newName = name ?? `${c.name} (copy)`;
    for (let i = 2; !name && (await prisma.course.findFirst({ where: { name: { equals: newName, mode: 'insensitive' } } })); i++) newName = `${c.name} (copy ${i})`;
    await assertUniqueName(newName);
    const created = await prisma.$transaction(async (tx) => {
      const last = await tx.course.aggregate({ _max: { displayOrder: true } });
      return tx.course.create({
        data: {
          name: newName,
          category: c.category,
          discipline: c.discipline,
          deliveryMode: c.deliveryMode,
          isActive: true,
          isPublished: false,
          slug: await uniqueSlug(tx, newName),
          publicSummary: c.publicSummary,
          publicForWhom: c.publicForWhom,
          imageUrl: c.imageUrl,
          requiresCertificate: c.requiresCertificate,
          minAge: c.minAge,
          displayOrder: (last._max.displayOrder ?? 0) + 10,
          plans: {
            create: c.plans
              .filter((p) => p.isActive)
              .map((p) => ({ title: p.title, durationType: p.durationType, durationValue: p.durationValue, pricePaise: p.pricePaise, depositPaise: p.depositPaise })),
          },
          // Groups keep their days and seats; start dates are left for you to set.
          timings: {
            create: c.timings
              .filter((t) => t.isActive)
              .map((t) => {
                const days = Array.isArray(t.days) ? (t.days as string[]) : [];
                const start = t.startTime?.toISOString().slice(11, 16) ?? null;
                const end = t.endTime?.toISOString().slice(11, 16) ?? null;
                return { label: timeName({ days, startTime: start, endTime: end, startsOn: null }) || t.label, days, startTime: t.startTime, endTime: t.endTime, capacity: t.capacity };
              }),
          },
        },
      });
    });
    await log(req, 'CLASS_COPIED', created.id, { from: id });
    res.status(201).json({ ok: true, class: await presentClass(prisma, await loadClass(created.id)) });
  }),
);

export type { ClassStatus };
