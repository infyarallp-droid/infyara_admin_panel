// Online bookings end to end: plan + batch → details → health → agreements → signature →
// payment → confirmed (or held for staff review). Real Express app + real PostgreSQL;
// Razorpay is the local mock from setup.ts.
import { razorpayMock, TEST_CRON_SECRET, TEST_RZP_SECRET, TEST_SERVICE_KEY, whatsappMock } from './setup.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { before, describe, it } from 'node:test';
import { addDaysISO } from '@moksha/shared';
import { CONTENT_DEFAULTS } from '../src/modules/cms/defaults.js';
import { call, createStudent, day, nextMobile, prisma, resetDatabase, TODAY, tokenFor } from './helpers.js';

let admin: string;
let manager: string;
let trainer: string;
let frontDesk: string;

const ALL_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const ids = {} as {
  studioPlan: string;
  mwf: string; // Mon/Wed/Fri, 2 seats
  tueThu: string; // Tue/Thu, 1 seat
  daily: string; // every day, no limit
  onlinePlan: string;
  ttc300Plan: string;
  ttc300Cohort: string;
  ttc200Plan: string;
  ttc200Cohort: string;
};

before(async () => {
  await resetDatabase();
  admin = await tokenFor('ADMIN');
  manager = await tokenFor('MANAGER');
  trainer = await tokenFor('TRAINER');
  frontDesk = await tokenFor('FRONT_DESK');

  // A template with high-risk options (the shared test template only has "fit" and BP).
  await prisma.consentTemplate.updateMany({ data: { isActive: false } });
  await prisma.consentTemplate.create({
    data: {
      version: 2,
      title: 'Student Consent, Risk Acknowledgement & Code of Conduct',
      isActive: true,
      sections: {
        healthOptions: [
          { key: 'none_fit', label: 'None of the below / I am currently fit to participate' },
          { key: 'bp', label: 'High/low BP' },
          { key: 'back_neck', label: 'Back/neck problem' },
          { key: 'heart', label: 'Heart/cardiovascular condition' },
          { key: 'pregnancy_postpartum', label: 'Pregnancy/postpartum' },
        ],
        clauses: { safety: ['Safety clause.'], policies: ['Policy clause.'], conduct: ['Conduct clause.'], final: ['Final clause.'] },
      },
    },
  });

  const studio = await prisma.course.create({
    data: {
      name: 'Morning Hatha',
      code: 'BK-HATHA',
      category: 'REGULAR',
      discipline: 'YOGA',
      deliveryMode: 'OFFLINE',
      slug: 'morning-hatha',
      isPublished: true,
      publicSummary: 'Hatha in the studio.',
      plans: { create: [{ title: '1 Month', durationType: 'MONTH_1', durationValue: 30, pricePaise: 250000n, isOnlinePurchasable: true }] },
      timings: {
        create: [
          { label: 'Mon/Wed/Fri 7 AM', days: ['MON', 'WED', 'FRI'], capacity: 2 },
          { label: 'Tue/Thu 8 AM', days: ['TUE', 'THU'], capacity: 1 },
          { label: 'Daily 6 PM', days: ALL_DAYS },
        ],
      },
    },
    include: { plans: true, timings: true },
  });
  ids.studioPlan = studio.plans[0].id;
  ids.mwf = studio.timings.find((t) => t.label.startsWith('Mon'))!.id;
  ids.tueThu = studio.timings.find((t) => t.label.startsWith('Tue'))!.id;
  ids.daily = studio.timings.find((t) => t.label.startsWith('Daily'))!.id;

  const online = await prisma.course.create({
    data: {
      name: 'Live Mat Pilates',
      code: 'BK-PILATES-LIVE',
      category: 'REGULAR',
      discipline: 'PILATES',
      deliveryMode: 'ONLINE',
      slug: 'live-mat-pilates',
      isPublished: true,
      publicSummary: 'Live online.',
      plans: { create: [{ title: '1 Month', durationType: 'MONTH_1', durationValue: 30, pricePaise: 200000n, isOnlinePurchasable: true }] },
    },
    include: { plans: true },
  });
  ids.onlinePlan = online.plans[0].id;

  const ttc300 = await prisma.course.create({
    data: {
      name: '300-Hour Advanced TTC',
      code: 'BK-TTC300',
      category: 'TEACHER_TRAINING',
      discipline: 'YOGA',
      deliveryMode: 'OFFLINE',
      slug: '300-hour-advanced-ttc',
      isPublished: true,
      publicSummary: 'Advanced training.',
      requiresCertificate: true,
      plans: { create: [{ title: '300 hours', durationType: 'HRS_300', pricePaise: 6000000n, depositPaise: 1000000n, isOnlinePurchasable: true }] },
      timings: { create: [{ label: 'January cohort', days: ['SAT', 'SUN'], capacity: 10, startsOn: new Date(`${day(30)}T00:00:00Z`) }] },
    },
    include: { plans: true, timings: true },
  });
  ids.ttc300Plan = ttc300.plans[0].id;
  ids.ttc300Cohort = ttc300.timings[0].id;

  const ttc200 = await prisma.course.create({
    data: {
      name: '200-Hour TTC',
      code: 'BK-TTC200',
      category: 'TEACHER_TRAINING',
      discipline: 'YOGA',
      deliveryMode: 'OFFLINE',
      slug: '200-hour-ttc',
      isPublished: true,
      publicSummary: 'Foundational training.',
      plans: { create: [{ title: '200 hours', durationType: 'HRS_200', pricePaise: 5000000n, depositPaise: 1000000n, isOnlinePurchasable: true }] },
      timings: { create: [{ label: 'December cohort', days: ['SAT', 'SUN'], capacity: 10, startsOn: new Date(`${day(20)}T00:00:00Z`) }] },
    },
    include: { plans: true, timings: true },
  });
  ids.ttc200Plan = ttc200.plans[0].id;
  ids.ttc200Cohort = ttc200.timings[0].id;
});

// ───────────────────────── helpers ─────────────────────────

let ipSeq = 1;
function site(method: string, path: string, opts: { body?: unknown; session?: string } = {}) {
  const headers: Record<string, string> = { 'x-client-ip': `10.9.${Math.floor(ipSeq / 250)}.${ipSeq++ % 250}`, 'x-service-key': TEST_SERVICE_KEY, 'user-agent': 'BookingTest/1.0' };
  if (opts.session) headers.authorization = `Bearer ${opts.session}`;
  return call(method, path, { body: opts.body, headers });
}

async function signup(fullName = 'Booking Student') {
  const mobile = nextMobile();
  const res = await site('POST', '/api/customer-auth/signup', { body: { fullName, mobile, password: 'Lotus2024', whatsappOptIn: false } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { mobile, token: res.body.token as string, accountId: res.body.account.id as string };
}

const DAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
/** The next date (from tomorrow) that falls on one of these weekdays. */
function nextOn(...codes: string[]) {
  for (let i = 1; i <= 14; i++) {
    const iso = day(i);
    if (codes.includes(DAY_CODES[new Date(`${iso}T00:00:00Z`).getUTCDay()])) return iso;
  }
  throw new Error('no date');
}

const DETAILS = {
  dob: '1990-05-17',
  gender: 'Female',
  address: '12 Lake Road, Bengaluru',
  emergencyContact: { name: 'Asha Rao', relation: 'Sister', phone: '9876543210' },
};
const AGREE = { safety: true, policies: true, conduct: true, final: true, dataProcessing: true, refundPolicy: true, whatsappOptIn: true };
const FIT = { flags: { none_fit: true } };
const TYPED = { signature: { method: 'TYPED', name: 'Booking Student' } };
const SIGNATURE_PNG = `data:image/png;base64,${Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
).toString('base64')}`;
const PDF_DATA_URL = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n% certificate\n%%EOF\n').toString('base64')}`;

const rzpSig = (orderId: string, paymentId: string) => crypto.createHmac('sha256', TEST_RZP_SECRET).update(`${orderId}|${paymentId}`).digest('hex');

async function start(token: string, body: Record<string, unknown>) {
  const res = await site('POST', '/api/account/bookings', { session: token, body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.booking.id as string;
}

async function fill(token: string, id: string, steps: Record<string, unknown> = {}) {
  const res = await site('PATCH', `/api/account/bookings/${id}`, {
    session: token,
    body: { details: DETAILS, health: FIT, agreements: AGREE, ...steps },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res;
}

async function sign(token: string, id: string, body: unknown = TYPED) {
  return site('POST', `/api/account/bookings/${id}/sign`, { session: token, body });
}

/** Open the payment and complete it through the (mock) Razorpay checkout. */
async function pay(token: string, id: string) {
  const opened = await site('POST', `/api/account/bookings/${id}/pay`, { session: token });
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const gatewayOrderId = opened.body.order.gatewayOrderId as string;
  const payment = razorpayMock.pay(gatewayOrderId);
  const verified = await site('POST', '/api/account/payments/verify', {
    session: token,
    body: { razorpay_order_id: gatewayOrderId, razorpay_payment_id: payment.id, razorpay_signature: rzpSig(gatewayOrderId, payment.id) },
  });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  return { opened, verified, payment, gatewayOrderId };
}

const loadBooking = (id: string) => prisma.booking.findUniqueOrThrow({ where: { id } });

/** Notifications are sent just after the payment is saved (the student is not kept waiting), so poll briefly. */
async function eventually<T>(check: () => Promise<T | null>, ms = 3000): Promise<T | null> {
  const until = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found || Date.now() > until) return found;
    await new Promise((r) => setTimeout(r, 50));
  }
}

// ───────────────────────── Public options ─────────────────────────

describe('Booking options on the website', () => {
  it('lists plans sold online, batches with seats left and the course rules', async () => {
    const res = await call('GET', '/api/public/booking/morning-hatha');
    assert.equal(res.status, 200);
    assert.equal(res.body.bookable, true);
    assert.equal(res.body.plans.length, 1);
    assert.equal(res.body.plans[0].totalPaise, '250000');
    const mwf = res.body.batches.find((b: any) => b.id === ids.mwf);
    assert.deepEqual(mwf.days, ['MON', 'WED', 'FRI']);
    assert.equal(mwf.seatsLeft, 2);
    assert.equal(res.body.batches.find((b: any) => b.id === ids.daily).seatsLeft, null, 'no limit set');

    const ttc = await call('GET', '/api/public/booking/300-hour-advanced-ttc');
    assert.equal(ttc.body.course.requiresCertificate, true);
    assert.equal(ttc.body.plans[0].depositPaise, '1000000');
    assert.equal(ttc.body.batches[0].startsOn, day(30));

    assert.equal((await call('GET', '/api/public/booking/no-such-course')).status, 404);
  });
});

// ───────────────────────── Regular classes ─────────────────────────

describe('Booking a regular class', () => {
  it('books, signs and pays: student, enrolment in the batch, paid invoice and a signed consent form', async () => {
    const web = await signup('Priya Sharma');
    const startDate = nextOn('MON', 'WED', 'FRI');
    const id = await start(web.token, { coursePlanId: ids.studioPlan, classTimingId: ids.mwf, startDate });

    // Paying before signing is refused.
    const early = await site('POST', `/api/account/bookings/${id}/pay`, { session: web.token });
    assert.equal(early.status, 400);
    assert.equal(early.body.code, 'NOT_SIGNED');

    // The form wording comes with the booking while it can be edited.
    const got = await site('GET', `/api/account/bookings/${id}`, { session: web.token });
    assert.equal(got.body.form.healthOptions.length, 5);
    assert.deepEqual(got.body.form.clauses.online, [], 'no online clauses for a studio class');

    await fill(web.token, id);
    const signed = await sign(web.token, id, { signature: { method: 'DRAWN', name: 'Priya Sharma', image: SIGNATURE_PNG } });
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    assert.equal(signed.body.booking.signed.method, 'DRAWN');
    assert.ok(!JSON.stringify(signed.body).includes('base64'), 'the signature image is never sent back');

    const { opened, verified } = await pay(web.token, id);
    assert.equal(opened.body.order.amountPaise, '250000', 'amount decided by the server');
    assert.equal(opened.body.booking.status, 'PAYMENT_PENDING');
    assert.ok(opened.body.booking.holdExpiresAt);
    assert.equal(verified.body.order.status, 'PAID');

    const b = await loadBooking(id);
    assert.equal(b.status, 'CONFIRMED');
    const student = await prisma.student.findUniqueOrThrow({ where: { id: b.studentId! } });
    assert.equal(student.address, DETAILS.address);
    assert.equal(student.emergencyContactName, 'Asha Rao');
    assert.equal(student.isMinor, false);
    const enrollment = await prisma.enrollment.findUniqueOrThrow({ where: { id: b.enrollmentId! }, include: { invoices: true } });
    assert.equal(enrollment.classTimingId, ids.mwf, 'enrolled in the chosen batch');
    assert.equal(enrollment.startDate.toISOString().slice(0, 10), startDate);
    assert.equal(enrollment.invoices[0].status, 'PAID');

    const form = await prisma.consentForm.findUniqueOrThrow({ where: { id: b.consentFormId! } });
    assert.equal(form.status, 'FINALIZED');
    assert.equal(form.source, 'ONLINE');
    assert.equal(form.enrollmentId, enrollment.id);
    assert.equal(form.healthReview, 'NOT_NEEDED');
    assert.equal(form.dataProcessingAck, true);
    assert.equal(form.templateVersion, 2);
    assert.equal(form.batchTimingLabel, 'Mon/Wed/Fri 7 AM');
    assert.equal((form.signatureEvidence as any).ip?.startsWith('10.9.'), true, 'the forwarded visitor IP is recorded');
    assert.equal((form.signatureEvidence as any).bookingNo, b.bookingNo);

    const pdf = await site('GET', `/api/account/bookings/${id}/consent-pdf`, { session: web.token });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.raw.subarray(0, 5).toString(), '%PDF-');
    const staffPdf = await call('GET', `/api/consent/forms/${form.id}/pdf`, { token: frontDesk });
    assert.equal(staffPdf.status, 200);

    const optIn = await prisma.whatsAppConsent.findFirst({ where: { mobile: web.mobile }, orderBy: { createdAt: 'desc' } });
    assert.equal(optIn?.state, 'OPTED_IN');
    assert.equal(optIn?.source, 'ONLINE_BOOKING');

    // Confirmed bookings are cancelled through the studio.
    const cancel = await site('POST', `/api/account/bookings/${id}/cancel`, { session: web.token });
    assert.equal(cancel.status, 409);
    assert.equal(cancel.body.code, 'CONTACT_STUDIO');
  });

  it('checks the date, the health answers and every agreement before signing', async () => {
    const web = await signup();
    const wrongDay = nextOn('TUE');
    const bad = await site('POST', '/api/account/bookings', { session: web.token, body: { coursePlanId: ids.studioPlan, classTimingId: ids.mwf, startDate: wrongDay } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /Monday, Wednesday, Friday/);
    const noBatch = await site('POST', '/api/account/bookings', { session: web.token, body: { coursePlanId: ids.studioPlan, startDate: wrongDay } });
    assert.equal(noBatch.status, 400, 'a course with batches needs one chosen');

    const id = await start(web.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(3) });
    const both = await site('PATCH', `/api/account/bookings/${id}`, { session: web.token, body: { health: { flags: { none_fit: true, bp: true } } } });
    assert.equal(both.status, 400, '"fit" cannot be ticked with a condition');
    const unknown = await site('PATCH', `/api/account/bookings/${id}`, { session: web.token, body: { health: { flags: { made_up: true } } } });
    assert.equal(unknown.status, 400);

    await fill(web.token, id, { agreements: { ...AGREE, refundPolicy: false } });
    const missing = await sign(web.token, id);
    assert.equal(missing.status, 400);
    assert.equal(missing.body.step, 'agreements');
    assert.match(missing.body.error, /Refund policy/);

    await fill(web.token, id);
    assert.equal((await sign(web.token, id)).status, 200);
    // Changing an answer after signing means signing again.
    await site('PATCH', `/api/account/bookings/${id}`, { session: web.token, body: { health: { flags: { bp: true } } } });
    assert.equal((await loadBooking(id)).consent && (await site('GET', `/api/account/bookings/${id}`, { session: web.token })).body.booking.signed, null);
  });

  it('a high-risk condition never stops a booking; the trainer gets a note to adapt the practice', async () => {
    const web = await signup('Meena Iyer');
    const id = await start(web.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(2) });
    // The doctor question is optional, and a "No" does not stop anything either.
    const unanswered = await site('PATCH', `/api/account/bookings/${id}`, { session: web.token, body: { health: { flags: { heart: true } } } });
    assert.equal(unanswered.status, 200, JSON.stringify(unanswered.body));
    const res = await fill(web.token, id, { health: { flags: { heart: true }, notes: { heart: 'Stent 2022' }, doctorClearance: false } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.talkToUs, undefined);
    assert.equal((await loadBooking(id)).leadId, null, 'no call-back is created');

    assert.equal((await sign(web.token, id)).status, 200);
    await pay(web.token, id);
    const b = await loadBooking(id);
    assert.equal(b.status, 'CONFIRMED', 'confirmed as soon as it is paid');
    assert.deepEqual(b.reviewReasons, []);
    const form = await prisma.consentForm.findUniqueOrThrow({ where: { id: b.consentFormId! } });
    assert.equal(form.healthReview, 'PENDING');
    assert.ok(await eventually(() => prisma.notification.findFirst({ where: { type: 'CONSENT_PENDING', entityId: form.id } })));

    // The instructor sees it where they look before class: the class's student list, health notes first.
    const { courseId } = await prisma.coursePlan.findUniqueOrThrow({ where: { id: ids.studioPlan } });
    const fit = await signup('Aarav Fit');
    const fitId = await start(fit.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(2) });
    await fill(fit.token, fitId);
    assert.equal((await sign(fit.token, fitId)).status, 200);
    await pay(fit.token, fitId);
    const accountant = await tokenFor('ACCOUNTANT');
    assert.equal((await call('GET', `/api/classes/${courseId}/students`, { token: accountant })).status, 403, 'health notes are not for accountants');
    const roster = await call('GET', `/api/classes/${courseId}/students`, { token: trainer });
    assert.equal(roster.status, 200, JSON.stringify(roster.body));
    assert.ok(roster.body.withHealthNotes >= 1);
    const daily = roster.body.groups.find((g: any) => g.timeId === ids.daily);
    assert.equal(daily.name, 'Daily 6 PM');
    const names = daily.students.map((r: any) => r.student.fullName);
    assert.ok(names.indexOf('Meena Iyer') < names.indexOf('Aarav Fit'), `health notes come first: ${names.join(', ')}`);
    const meena = daily.students.find((r: any) => r.student.fullName === 'Meena Iyer');
    assert.equal(meena.isNew, true);
    assert.deepEqual(meena.health.conditions, [{ key: 'heart', label: 'Heart/cardiovascular condition', note: 'Stent 2022' }]);
    assert.equal(meena.health.doctorClearance, false);
    assert.equal(meena.health.review, 'PENDING');
    const aarav = daily.students.find((r: any) => r.student.fullName === 'Aarav Fit');
    assert.deepEqual(aarav.health.conditions, [], '"fit" is not a condition');

    // ...and on the student's page, for everyone but accountants.
    const profile = await call('GET', `/api/students/${form.studentId}`, { token: frontDesk });
    assert.equal(profile.body.student.health.formId, form.id);
    assert.equal((await call('GET', `/api/students/${form.studentId}`, { token: accountant })).body.student.health, undefined);

    assert.equal((await call('POST', `/api/consent/forms/${form.id}/health-review`, { token: frontDesk, body: { status: 'CLEARED' } })).status, 403);
    const cleared = await call('POST', `/api/consent/forms/${form.id}/health-review`, { token: trainer, body: { status: 'CLEARED', note: 'Gentle modifications' } });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.form.healthReview, 'CLEARED');
    const read = (await call('GET', `/api/students/${form.studentId}`, { token: trainer })).body.student.health;
    assert.equal(read.review, 'CLEARED');
    assert.equal(read.reviewNote, 'Gentle modifications');
    assert.equal(read.reviewedBy, 'Test TRAINER');
  });

  it('lists bookings started but not paid, with the step they stopped at, for the front desk to call', async () => {
    const web = await signup('Unfinished Student');
    const id = await start(web.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(3) });
    await site('PATCH', `/api/account/bookings/${id}`, { session: web.token, body: { details: DETAILS } });
    const list = await call('GET', `/api/bookings?status=UNFINISHED&q=${encodeURIComponent('Unfinished Student')}`, { token: frontDesk });
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const row = list.body.bookings.find((r: any) => r.id === id);
    assert.ok(row, 'the draft is listed');
    assert.equal(row.stoppedAt, 'HEALTH');
    assert.equal(row.bookedSince, false);
    assert.equal(row.account.mobile, web.mobile);
    assert.ok(list.body.counts.UNFINISHED >= 1);
    const all = await call('GET', `/api/bookings?q=${encodeURIComponent('Unfinished Student')}`, { token: frontDesk });
    assert.ok(!all.body.bookings.some((r: any) => r.id === id), '"All" still leaves unfinished bookings out');

    // An expired attempt is still listed, marked once the student has booked that class after all.
    await prisma.booking.update({ where: { id }, data: { status: 'EXPIRED' } });
    const again = await start(web.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(3) });
    assert.notEqual(again, id);
    await fill(web.token, again);
    assert.equal((await sign(web.token, again)).status, 200);
    await pay(web.token, again);
    const after = await call('GET', `/api/bookings?status=UNFINISHED&q=${encodeURIComponent('Unfinished Student')}`, { token: frontDesk });
    const ids_ = after.body.bookings.map((r: any) => r.id);
    assert.ok(!ids_.includes(again), 'a paid booking is not unfinished');
    assert.equal(after.body.bookings.find((r: any) => r.id === id)?.bookedSince, true);
  });

  it('under 18: a guardian must co-sign', async () => {
    const web = await signup('Teen Student');
    const id = await start(web.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(2) });
    const dob = `${Number(TODAY.slice(0, 4)) - 14}-01-15`;
    await fill(web.token, id, { details: { ...DETAILS, dob } });
    const alone = await sign(web.token, id);
    assert.equal(alone.status, 400);
    assert.match(alone.body.error, /guardian/i);
    const withGuardian = await sign(web.token, id, {
      signature: { method: 'TYPED', name: 'Teen Student' },
      guardian: { relation: 'Mother', phone: '9811122233', signature: { method: 'TYPED', name: 'Lakshmi Student' } },
    });
    assert.equal(withGuardian.status, 200, JSON.stringify(withGuardian.body));
    await pay(web.token, id);
    const b = await loadBooking(id);
    assert.equal((await prisma.student.findUniqueOrThrow({ where: { id: b.studentId! } })).isMinor, true);
    const form = await prisma.consentForm.findUniqueOrThrow({ where: { id: b.consentFormId! } });
    assert.equal((form.signatureEvidence as any).guardian.name, 'Lakshmi Student');
    assert.ok(form.guardianSignedDate);
  });

  it('online classes add their own clauses to agree to', async () => {
    const web = await signup();
    const id = await start(web.token, { coursePlanId: ids.onlinePlan, startDate: day(4) });
    const got = await site('GET', `/api/account/bookings/${id}`, { session: web.token });
    assert.equal(got.body.booking.mode, 'ONLINE');
    assert.ok(got.body.form.clauses.online.length > 0);
    await fill(web.token, id);
    const missing = await sign(web.token, id);
    assert.equal(missing.status, 400);
    assert.match(missing.body.error, /Online classes/);
    await fill(web.token, id, { agreements: { ...AGREE, online: true } });
    assert.equal((await sign(web.token, id)).status, 200);
    await pay(web.token, id);
    const form = await prisma.consentForm.findUniqueOrThrow({ where: { id: (await loadBooking(id)).consentFormId! } });
    assert.ok(((form.clauseSnapshot as any).clauses.online as string[]).length > 0, 'the online wording is frozen with the form');
  });

  it('a studio record with the same mobile must be linked first; linked students get their details filled in', async () => {
    const existing = await createStudent(admin, { fullName: 'Desk Student', address: 'Old address 1', emergencyContactName: 'Ravi' });
    const res = await site('POST', '/api/customer-auth/signup', { body: { fullName: 'Desk Student', mobile: existing.mobile, password: 'Lotus2024', whatsappOptIn: false } });
    const token = res.body.token as string;
    const blocked = await site('POST', '/api/account/bookings', { session: token, body: { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(2) } });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'LINK_REQUIRED');

    await call('POST', `/api/website-logins/${res.body.account.id}/link`, { token: admin, body: { studentId: existing.id } });
    const ok = await site('POST', '/api/account/bookings', { session: token, body: { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(2) } });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.prefill.details.address, 'Old address 1');
  });

  it('returning students can skip their details and health answers when nothing has changed', async () => {
    const web = await signup('Returning Student');
    const first = await start(web.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(2) });
    await fill(web.token, first, { health: { flags: { back_neck: true }, notes: { back_neck: 'Old injury, fine now' } } });
    assert.equal((await sign(web.token, first)).status, 200);
    await pay(web.token, first);

    // A second booking: everything is already known, so the website can offer "Yes, still correct".
    const res = await site('POST', '/api/account/bookings', { session: web.token, body: { coursePlanId: ids.onlinePlan, startDate: day(5) } });
    assert.equal(res.status, 201);
    const quick = res.body.prefill.quickConfirm;
    assert.ok(quick, JSON.stringify(res.body.prefill));
    assert.equal(quick.details.emergencyContact.name, 'Asha Rao');
    assert.deepEqual(quick.health.flags, { back_neck: true });
    assert.equal(quick.health.notes.back_neck, 'Old injury, fine now');
    assert.deepEqual(quick.healthSummary, ['Back/neck problem']);
    // "Yes, still correct" sends both steps at once.
    const saved = await site('PATCH', `/api/account/bookings/${res.body.booking.id}`, { session: web.token, body: { details: quick.details, health: quick.health } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));

    // A high-risk answer is offered the same shortcut: it never stops a booking.
    const other = await signup('Desk Heart Student');
    const studentRes = await prisma.customerAccount.findUniqueOrThrow({ where: { id: other.accountId } });
    const student = await createStudent(admin, { fullName: 'Desk Heart Student', mobile: '8' + studentRes.mobile.slice(1, 9) + '7', dob: '1980-01-01', address: '1 Main Road', emergencyContactName: 'X Y', emergencyContactRelation: 'Son', emergencyContactPhone: '9876500000' });
    await call('POST', `/api/website-logins/${other.accountId}/link`, { token: admin, body: { studentId: student.id } });
    await prisma.consentForm.create({
      data: { studentId: student.id, formDate: new Date(), templateVersion: 2, status: 'FINALIZED', finalizedAt: new Date(), healthFlags: { heart: true }, consentSafetyAck: true, studioPoliciesAck: true, codeOfConductAck: true, finalAck: true },
    });
    const noQuick = await site('POST', '/api/account/bookings', { session: other.token, body: { coursePlanId: ids.onlinePlan, startDate: day(5) } });
    assert.equal(noQuick.status, 201, JSON.stringify(noQuick.body));
    assert.deepEqual(noQuick.body.prefill.quickConfirm?.health.flags, { heart: true }, JSON.stringify(noQuick.body.prefill));
    assert.equal(noQuick.body.prefill.details.address, '1 Main Road', 'details are still filled in');
  });

  it('bookings are private to their account', async () => {
    const a = await signup();
    const b = await signup();
    const id = await start(a.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(2) });
    assert.equal((await site('GET', `/api/account/bookings/${id}`, { session: b.token })).status, 404);
    assert.equal((await site('PATCH', `/api/account/bookings/${id}`, { session: b.token, body: { health: FIT } })).status, 404);
    assert.equal((await site('GET', `/api/account/bookings/${id}`)).status, 401);
  });
});

// ───────────────────────── Seats ─────────────────────────

describe('Batch capacity', () => {
  it('holds the seat while paying, frees it when the hold lapses, and never overbooks', async () => {
    const startDate = nextOn('TUE', 'THU');
    const first = await signup('First Payer');
    const firstId = await start(first.token, { coursePlanId: ids.studioPlan, classTimingId: ids.tueThu, startDate });
    await fill(first.token, firstId);
    await sign(first.token, firstId);
    const opened = await site('POST', `/api/account/bookings/${firstId}/pay`, { session: first.token });
    assert.equal(opened.status, 201);

    // The only seat is held: nobody else can start.
    const second = await signup('Second Payer');
    const full = await site('POST', '/api/account/bookings', { session: second.token, body: { coursePlanId: ids.studioPlan, classTimingId: ids.tueThu, startDate } });
    assert.equal(full.status, 409);
    assert.equal(full.body.code, 'BATCH_FULL');

    // The first payer walks away; the hold lapses and the second takes the seat.
    await prisma.booking.update({ where: { id: firstId }, data: { holdExpiresAt: new Date(Date.now() - 60_000) } });
    const secondId = await start(second.token, { coursePlanId: ids.studioPlan, classTimingId: ids.tueThu, startDate });
    await fill(second.token, secondId);
    await sign(second.token, secondId);
    await pay(second.token, secondId);
    assert.equal((await loadBooking(secondId)).status, 'CONFIRMED');

    // The first payment arrives late: the money is flagged for review, not squeezed into a full batch.
    const gatewayOrderId = opened.body.order.gatewayOrderId as string;
    const late = razorpayMock.pay(gatewayOrderId);
    const v = await site('POST', '/api/account/payments/verify', {
      session: first.token,
      body: { razorpay_order_id: gatewayOrderId, razorpay_payment_id: late.id, razorpay_signature: rzpSig(gatewayOrderId, late.id) },
    });
    assert.equal(v.body.order.status, 'NEEDS_REVIEW');
    assert.match(v.body.order.failureReason, /filled up/);
    assert.equal(await prisma.enrollment.count({ where: { classTimingId: ids.tueThu } }), 1);

    const options = await call('GET', '/api/public/booking/morning-hatha');
    assert.equal(options.body.batches.find((b: any) => b.id === ids.tueThu).full, true);
  });
});

// ───────────────────────── Teacher training: deposit; review only if a course needs a certificate ─────────────────────────
// No admin screen sets "requires certificate" any more; the 300-hour fixture sets it directly so the
// (dormant) review tools stay tested.

const TRAINING = { practiceMonths: 30, styles: 'Hatha, Vinyasa', goals: 'Teach' };

async function ttc300Booking(name: string) {
  const web = await signup(name);
  const id = await start(web.token, { coursePlanId: ids.ttc300Plan, classTimingId: ids.ttc300Cohort });
  await fill(web.token, id, { training: TRAINING });
  return { web, id };
}

describe('Teacher training', () => {
  it('a course flagged as needing a certificate: pays the deposit and waits for a manager', async () => {
    const { web, id } = await ttc300Booking('Arjun Mehta');
    const got = await site('GET', `/api/account/bookings/${id}`, { session: web.token });
    assert.equal(got.body.booking.startDate, day(30), 'a cohort starts on its own date');

    const noCert = await sign(web.token, id);
    assert.equal(noCert.status, 400);
    assert.match(noCert.body.error, /certificate/);
    const fake = await site('POST', `/api/account/bookings/${id}/documents`, {
      session: web.token,
      body: { kind: 'CERTIFICATE', fileName: 'cert.pdf', dataUrl: `data:application/pdf;base64,${Buffer.from('not a pdf').toString('base64')}` },
    });
    assert.equal(fake.status, 400, 'the file type comes from its contents');
    const up = await site('POST', `/api/account/bookings/${id}/documents`, { session: web.token, body: { kind: 'CERTIFICATE', fileName: '200hr cert.pdf', dataUrl: PDF_DATA_URL } });
    assert.equal(up.status, 201, JSON.stringify(up.body));

    const signed = await sign(web.token, id);
    assert.equal(signed.status, 200);

    const { opened, verified } = await pay(web.token, id);
    assert.equal(opened.body.order.amountPaise, '1000000', 'only the deposit is charged');
    assert.equal(opened.body.booking.isDeposit, true);
    assert.equal(verified.body.order.status, 'ON_HOLD');

    let b = await loadBooking(id);
    assert.equal(b.status, 'UNDER_REVIEW');
    assert.deepEqual(b.reviewReasons, ['CERTIFICATE']);
    assert.equal(b.enrollmentId, null, 'no studio records until approved');
    assert.equal(await prisma.student.count({ where: { mobile: web.mobile } }), 0);
    assert.ok(await eventually(() => prisma.notification.findFirst({ where: { entity: 'booking', entityId: id, roleTarget: 'MANAGER' } })));

    const queue = await call('GET', '/api/bookings?status=REVIEW', { token: manager });
    assert.ok(queue.body.bookings.some((r: any) => r.id === id));
    const detail = await call('GET', `/api/bookings/${id}`, { token: manager });
    assert.equal(detail.body.booking.training.practiceMonths, 30);
    const docId = detail.body.booking.documents[0].id;
    const file = await call('GET', `/api/bookings/${id}/documents/${docId}/file`, { token: manager });
    assert.equal(file.raw.subarray(0, 5).toString(), '%PDF-');

    assert.equal((await call('POST', `/api/bookings/${id}/approve`, { token: trainer, body: {} })).status, 403, 'a certificate needs a manager');
    const approved = await call('POST', `/api/bookings/${id}/approve`, { token: manager, body: { note: 'Certificate from a listed school' } });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));

    b = await loadBooking(id);
    assert.equal(b.status, 'CONFIRMED');
    const invoice = await prisma.invoice.findFirstOrThrow({ where: { enrollmentId: b.enrollmentId! } });
    assert.equal(invoice.totalPaise, 6000000n);
    assert.equal(invoice.amountPaidPaise, 1000000n);
    assert.equal(invoice.status, 'PARTIAL');
    assert.equal(invoice.dueDate?.toISOString().slice(0, 10), addDaysISO(day(30), -7), 'balance due a week before the start');
    assert.equal((await prisma.paymentOrder.findUniqueOrThrow({ where: { id: b.paymentOrderId! } })).status, 'PAID');
    const again = await call('POST', `/api/bookings/${id}/approve`, { token: manager, body: {} });
    assert.equal(again.status, 409, 'approving twice changes nothing');
    assert.equal(await prisma.payment.count({ where: { invoiceId: invoice.id } }), 1);
  });

  it('teacher training with a health condition: no certificate, no review, confirmed on the deposit', async () => {
    const web = await signup('Meera Nair');
    const id = await start(web.token, { coursePlanId: ids.ttc200Plan, classTimingId: ids.ttc200Cohort });
    await fill(web.token, id);
    const noAnswers = await sign(web.token, id);
    assert.equal(noAnswers.status, 400);
    assert.equal(noAnswers.body.step, 'training', 'the training questions are still asked (information only)');
    await fill(web.token, id, { training: { ...TRAINING, practiceMonths: 3 }, health: { flags: { back_neck: true }, notes: { back_neck: 'L4-L5 disc, no pain now' } } });
    assert.equal((await sign(web.token, id)).status, 200);
    const { opened, verified } = await pay(web.token, id);
    assert.equal(opened.body.order.amountPaise, '1000000', 'only the deposit is charged');
    assert.notEqual(verified.body.order.status, 'ON_HOLD');

    const b = await loadBooking(id);
    assert.equal(b.status, 'CONFIRMED');
    assert.deepEqual(b.reviewReasons, []);
    const invoice = await prisma.invoice.findFirstOrThrow({ where: { enrollmentId: b.enrollmentId! } });
    assert.equal(invoice.amountPaidPaise, 1000000n);
    assert.equal(invoice.status, 'PARTIAL');
    const form = await prisma.consentForm.findUniqueOrThrow({ where: { id: b.consentFormId! } });
    assert.equal(form.healthReview, 'PENDING', 'the trainer is told about it');
    assert.ok(await eventually(() => prisma.notification.findFirst({ where: { type: 'CONSENT_PENDING', entityId: form.id } })));
  });

  it('staff can ask for more, the student answers; a wrong certificate gets another course offered', async () => {
    const { web, id } = await ttc300Booking('Rahul Verma');
    await site('POST', `/api/account/bookings/${id}/documents`, { session: web.token, body: { kind: 'CERTIFICATE', dataUrl: PDF_DATA_URL } });
    await sign(web.token, id);
    await pay(web.token, id);

    const ask = await call('POST', `/api/bookings/${id}/request-info`, { token: manager, body: { message: 'Please upload a clearer copy of the certificate' } });
    assert.equal(ask.status, 200);
    const seen = await site('GET', `/api/account/bookings/${id}`, { session: web.token });
    assert.equal(seen.body.booking.studentMessage, 'Please upload a clearer copy of the certificate');
    const reply = await site('POST', `/api/account/bookings/${id}/reply`, { session: web.token, body: { message: 'It was a 50-hour workshop, sorry' } });
    assert.equal(reply.status, 200);

    // Too cheap an alternative is refused (it would be less than what was paid).
    const cheap = await prisma.coursePlan.create({ data: { courseId: (await prisma.coursePlan.findUniqueOrThrow({ where: { id: ids.studioPlan } })).courseId, title: 'Drop-in', durationType: 'CUSTOM', durationValue: 1, pricePaise: 50000n } });
    const refused = await call('POST', `/api/bookings/${id}/offer`, { token: manager, body: { coursePlanId: cheap.id, classTimingId: ids.daily, startDate: day(5), message: 'Try a drop-in first' } });
    assert.equal(refused.status, 409);

    assert.equal((await call('POST', `/api/bookings/${id}/offer`, { token: trainer, body: { coursePlanId: ids.ttc200Plan, classTimingId: ids.ttc200Cohort, message: 'x'.repeat(10) } })).status, 403);
    const offered = await call('POST', `/api/bookings/${id}/offer`, {
      token: manager,
      body: { coursePlanId: ids.ttc200Plan, classTimingId: ids.ttc200Cohort, message: 'Your certificate is for 50 hours; the 200-hour course starting soon fits.' },
    });
    assert.equal(offered.status, 200, JSON.stringify(offered.body));
    assert.equal((await call('POST', `/api/bookings/${id}/approve`, { token: manager, body: {} })).status, 409, 'wait for the student');

    const view = await site('GET', `/api/account/bookings/${id}`, { session: web.token });
    assert.equal(view.body.booking.offer.course, '200-Hour TTC');
    const accepted = await site('POST', `/api/account/bookings/${id}/offer`, { session: web.token, body: { accept: true } });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    const b = await loadBooking(id);
    assert.equal(b.status, 'CONFIRMED');
    assert.equal(b.coursePlanId, ids.ttc200Plan);
    const invoice = await prisma.invoice.findFirstOrThrow({ where: { enrollmentId: b.enrollmentId! } });
    assert.equal(invoice.totalPaise, 5000000n);
    assert.equal(invoice.amountPaidPaise, 1000000n, 'the deposit moved across');
  });

  it('declined or cancelled under review: the full deposit is refunded once', async () => {
    const declined = await ttc300Booking('Declined Applicant');
    await site('POST', `/api/account/bookings/${declined.id}/documents`, { session: declined.web.token, body: { kind: 'CERTIFICATE', dataUrl: PDF_DATA_URL } });
    await sign(declined.web.token, declined.id);
    const { payment } = await pay(declined.web.token, declined.id);

    assert.equal((await call('POST', `/api/bookings/${declined.id}/decline`, { token: trainer, body: { reason: 'Not eligible' } })).status, 403);
    const refundsBefore = razorpayMock.refunds.length;
    const res = await call('POST', `/api/bookings/${declined.id}/decline`, { token: manager, body: { reason: 'The 300-hour course needs a 200-hour certificate.' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await call('POST', `/api/bookings/${declined.id}/decline`, { token: manager, body: { reason: 'Clicked twice by mistake' } })).status, 409);
    assert.equal(razorpayMock.refunds.length, refundsBefore + 1, 'one refund');
    assert.equal(razorpayMock.refunds.at(-1)!.amount, 1000000);
    const b = await loadBooking(declined.id);
    assert.equal(b.status, 'DECLINED');
    assert.equal(b.studentMessage, 'The 300-hour course needs a 200-hour certificate.');
    assert.equal((await prisma.paymentOrder.findUniqueOrThrow({ where: { id: b.paymentOrderId! } })).status, 'REFUNDED');
    assert.equal((await prisma.gatewayPayment.findUniqueOrThrow({ where: { gatewayPaymentId: payment.id } })).refundedPaise, 1000000n);

    const cancelled = await ttc300Booking('Changed Mind');
    await site('POST', `/api/account/bookings/${cancelled.id}/documents`, { session: cancelled.web.token, body: { kind: 'CERTIFICATE', dataUrl: PDF_DATA_URL } });
    await sign(cancelled.web.token, cancelled.id);
    await pay(cancelled.web.token, cancelled.id);
    const c = await site('POST', `/api/account/bookings/${cancelled.id}/cancel`, { session: cancelled.web.token });
    assert.equal(c.status, 200);
    assert.equal(c.body.booking.status, 'CANCELLED');
    assert.equal(razorpayMock.refunds.length, refundsBefore + 2);
  });
});

// ───────────────────────── Job runner ─────────────────────────

describe('Booking jobs', () => {
  it('expires abandoned drafts and reminds, then escalates, slow reviews', async () => {
    const web = await signup();
    const draftId = await start(web.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(5) });
    await prisma.$executeRaw`UPDATE "bookings" SET "updated_at" = NOW() - INTERVAL '8 days' WHERE "id" = ${draftId}::uuid`;

    const slow = await ttc300Booking('Slow Review');
    await site('POST', `/api/account/bookings/${slow.id}/documents`, { session: slow.web.token, body: { kind: 'CERTIFICATE', dataUrl: PDF_DATA_URL } });
    await sign(slow.web.token, slow.id);
    await pay(slow.web.token, slow.id);
    await prisma.booking.update({ where: { id: slow.id }, data: { reviewStartedAt: new Date(Date.now() - 30 * 3_600_000) } });

    const tick = () => call('POST', '/internal/jobs/tick', { headers: { 'x-cron-secret': TEST_CRON_SECRET } });
    const first = await tick();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(first.body.result.bookings.expiredDrafts >= 1, JSON.stringify(first.body.result.bookings));
    assert.ok(first.body.result.bookings.reminded >= 1);
    assert.equal((await loadBooking(draftId)).status, 'EXPIRED');
    assert.ok((await loadBooking(slow.id)).reviewRemindedAt);

    await prisma.booking.update({ where: { id: slow.id }, data: { reviewStartedAt: new Date(Date.now() - 50 * 3_600_000) } });
    const second = await tick();
    assert.ok(second.body.result.bookings.escalated >= 1, JSON.stringify(second.body.result.bookings));
    assert.ok(await prisma.notification.findFirst({ where: { entityId: slow.id, roleTarget: 'ADMIN', title: { startsWith: 'Overdue review' } } }));
  });
});

// ───────────────────────── WhatsApp booking messages ─────────────────────────

describe('WhatsApp booking messages', () => {
  it('one click submits the ready-made templates to Meta, switches their rules on once approved, and a paid booking gets the confirmation', async () => {
    const before = await call('GET', '/api/whatsapp/booking-messages', { token: admin });
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.ok(before.body.messages.every((m: any) => m.state === 'NOT_CREATED'));
    assert.equal((await call('POST', '/api/whatsapp/booking-messages/setup', { token: frontDesk })).status, 403);

    const first = await call('POST', '/api/whatsapp/booking-messages/setup', { token: admin });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.submitted, ['booking_confirmed', 'class_starts_soon', 'payment_thank_you', 'balance_due_soon']);
    assert.deepEqual(first.body.turnedOn, [], 'nothing is switched on before Meta approves');
    assert.ok(first.body.messages.every((m: any) => m.state === 'WAITING_FOR_META'));
    const submitted = whatsappMock.templates.find((t) => t.name === 'booking_confirmed')!;
    assert.equal(submitted.category, 'UTILITY');
    assert.match(submitted.components[0].text!, /^Hi \{\{1\}\}, your place is confirmed/);

    // Meta approves them: pressing again switches the rules on; a third press changes nothing.
    for (const t of whatsappMock.templates) t.status = 'APPROVED';
    const second = await call('POST', '/api/whatsapp/booking-messages/setup', { token: admin });
    assert.equal(second.body.submitted.length, 0, 'nothing is submitted twice');
    assert.equal(second.body.turnedOn.length, 4);
    assert.ok(
      second.body.messages.every((m: any) => m.state === 'ON'),
      JSON.stringify(second.body.messages),
    );
    assert.equal((await call('POST', '/api/whatsapp/booking-messages/setup', { token: admin })).body.turnedOn.length, 0);
    assert.equal(await prisma.reminderRule.count({ where: { isEnabled: true } }), 4);

    // The studio address comes from Website → Contact details.
    await prisma.contentBlock.upsert({
      where: { key: 'site.settings' },
      create: { key: 'site.settings', draft: {}, published: { ...CONTENT_DEFAULTS['site.settings'], address: ['12 Lake Road', 'Bengaluru'] } },
      update: { published: { ...CONTENT_DEFAULTS['site.settings'], address: ['12 Lake Road', 'Bengaluru'] } },
    });

    // A paid booking with WhatsApp ticked gets the confirmation, with the class time and where to go.
    whatsappMock.reset();
    const web = await signup('Kavya Menon');
    const startDate = day(3);
    const id = await start(web.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate });
    await fill(web.token, id);
    assert.equal((await sign(web.token, id)).status, 200);
    await pay(web.token, id);
    const calls = await eventually(async () => {
      const mine = whatsappMock.calls.filter((c) => c.to?.endsWith(web.mobile));
      return mine.length >= 2 ? mine : null;
    });
    assert.ok(calls, 'the confirmation and the payment thank-you are sent');
    const confirm = calls.find((c) => c.template === 'booking_confirmed')!;
    const readable = new Date(`${startDate}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    assert.deepEqual(confirm.params, ['Kavya', 'Morning Hatha (1 Month)', 'Daily 6 PM', readable, 'Moksha Wellness, 12 Lake Road, Bengaluru']);
    assert.ok(calls.some((c) => c.template === 'payment_thank_you'));

    // An online class says where to find the link instead of an address.
    const online = await signup('Online Kavya');
    const onlineId = await start(online.token, { coursePlanId: ids.onlinePlan, startDate: day(4) });
    await fill(online.token, onlineId, { agreements: { ...AGREE, online: true } });
    assert.equal((await sign(online.token, onlineId)).status, 200);
    await pay(online.token, onlineId);
    const onlineConfirm = await eventually(async () => whatsappMock.calls.find((c) => c.to?.endsWith(online.mobile) && c.template === 'booking_confirmed') ?? null);
    assert.equal(onlineConfirm?.params[4], 'Online — the Zoom link is in your Moksha Wellness account');
    assert.equal(onlineConfirm?.params[2], 'as arranged with the studio', 'no class time: a fallback, never an empty value');

    // No WhatsApp tick → no message.
    const quiet = await signup('No WhatsApp');
    const quietId = await start(quiet.token, { coursePlanId: ids.studioPlan, classTimingId: ids.daily, startDate: day(3) });
    await fill(quiet.token, quietId, { agreements: { ...AGREE, whatsappOptIn: false } });
    assert.equal((await sign(quiet.token, quietId)).status, 200);
    await pay(quiet.token, quietId);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(whatsappMock.calls.filter((c) => c.to?.endsWith(quiet.mobile)).length, 0);

    await prisma.reminderRule.updateMany({ data: { isEnabled: false } });
  });

  it('a reminder sent by hand from a class list: shows what each student gets, then sends it', async () => {
    assert.equal((await call('GET', '/api/whatsapp/reminders/options', { token: frontDesk })).status, 403);
    const options = await call('GET', '/api/whatsapp/reminders/options', { token: admin });
    assert.equal(options.status, 200, JSON.stringify(options.body));
    assert.equal(options.body.configured, true);
    assert.deepEqual(
      options.body.templates.slice(0, 2).map((t: any) => t.name),
      ['class_starts_soon', 'balance_due_soon'],
      'the usual reminders come first',
    );
    const soon = options.body.templates[0];
    const due = options.body.templates[1];
    assert.equal(soon.label, 'Class reminder (starts on…, time, where)');
    assert.deepEqual(soon.params, ['{first_name}', '{course}', '{start_date}', '{class_time}', '{where}']);

    const { courseId } = await prisma.coursePlan.findUniqueOrThrow({ where: { id: ids.studioPlan } });
    const kavya = await prisma.student.findFirstOrThrow({ where: { fullName: 'Kavya Menon' } });
    const quiet = await prisma.student.findFirstOrThrow({ where: { fullName: 'No WhatsApp' } });
    const preview = await call('POST', '/api/whatsapp/reminders/preview', {
      token: admin,
      body: { templateId: soon.id, params: soon.params, studentIds: [kavya.id, quiet.id], courseId },
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const [k, q] = preview.body.recipients;
    assert.equal(k.optedIn, true);
    assert.equal(k.missing, null);
    assert.match(k.text, /^Hi Kavya, a reminder that your Morning Hatha \(1 Month\) starts on .+\n\nClass time: Daily 6 PM\nWhere: Moksha Wellness, 12 Lake Road, Bengaluru/);
    assert.equal(q.optedIn, false, 'no WhatsApp tick: shown, but it will not go to them');

    // Kavya paid in full, so a balance reminder has nothing to say.
    const duePreview = await call('POST', '/api/whatsapp/reminders/preview', { token: admin, body: { templateId: due.id, params: due.params, studentIds: [kavya.id], courseId } });
    assert.equal(duePreview.body.recipients[0].missing, 'Nothing is due');

    whatsappMock.reset();
    const sent = await call('POST', '/api/whatsapp/campaigns', {
      token: admin,
      body: { name: 'Class reminder — Morning Hatha', templateId: soon.id, params: soon.params, studentIds: [kavya.id, quiet.id], courseId },
    });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.equal(sent.body.queued, 1);
    assert.equal(sent.body.skipped, 1);
    const msg = await eventually(async () => whatsappMock.calls.find((c) => c.to?.endsWith(kavya.mobile)) ?? null);
    assert.equal(msg?.template, 'class_starts_soon');
    assert.equal(msg?.params[1], 'Morning Hatha (1 Month)');
    assert.equal(whatsappMock.calls.filter((c) => c.to?.endsWith(quiet.mobile)).length, 0);

    // A message that can't be filled in is not sent (Meta would refuse a blank value anyway).
    const blank = await call('POST', '/api/whatsapp/campaigns', { token: admin, body: { name: 'Balance reminder', templateId: due.id, params: due.params, studentIds: [kavya.id], courseId } });
    assert.equal(blank.status, 201, JSON.stringify(blank.body));
    assert.equal(blank.body.queued, 0);
    assert.equal(blank.body.incomplete, 1);
    const log = await prisma.messageLog.findFirstOrThrow({ where: { campaignId: blank.body.campaign.id } });
    assert.equal(log.status, 'MISSING_DETAILS');
    assert.match(log.error ?? '', /Nothing is due/);

    // "Your class starts on…" doesn't fit someone who has already started.
    await prisma.enrollment.updateMany({ where: { studentId: kavya.id }, data: { startDate: new Date(`${day(-2)}T00:00:00Z`) } });
    const started = await call('POST', '/api/whatsapp/reminders/preview', { token: admin, body: { templateId: soon.id, params: soon.params, studentIds: [kavya.id], courseId } });
    assert.equal(started.body.recipients[0].missing, 'Already started');
  });
});
