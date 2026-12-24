// The admin "Classes" page: add a class with prices and class times in one go, one status
// to put it on the website, and edits that the website picks up.
import './setup.js';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { call, createStudent, day, enroll, prisma, resetDatabase, tokenFor } from './helpers.js';

let manager: string;
let frontDesk: string;
let trainer: string;
let admin: string;

before(async () => {
  await resetDatabase();
  manager = await tokenFor('MANAGER');
  frontDesk = await tokenFor('FRONT_DESK');
  trainer = await tokenFor('TRAINER');
  admin = await tokenFor('ADMIN');
});

const STUDIO_CLASS = {
  name: 'Morning Flow Yoga',
  type: 'REGULAR',
  discipline: 'YOGA',
  where: 'OFFLINE',
  prices: [
    { durationType: 'MONTH_1', priceRupees: 2500 },
    { durationType: 'MONTH_3', priceRupees: 6500 },
  ],
  times: [
    { days: ['WED', 'MON', 'FRI'], startTime: '07:00', endTime: '08:00', seats: 12 },
    { days: ['TUE', 'THU'], startTime: '18:30', endTime: '19:30', seats: 10 },
  ],
  website: { description: 'A gentle morning flow for all levels.', forWhom: 'Beginners welcome' },
};

const siteProgrammes = async () => (await call('GET', '/api/public/site')).body.programmes as any[];

describe('Add a class', () => {
  it('creates the class, prices and class times in one go and puts it on the website', async () => {
    const res = await call('POST', '/api/classes', { token: manager, body: { ...STUDIO_CLASS, goLive: true } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const c = res.body.class;
    assert.equal(c.status, 'LIVE');
    assert.equal(c.webAddress, 'morning-flow-yoga', 'web address made from the name');
    assert.deepEqual(c.prices.map((p: any) => p.name), ['1 month', '3 months'], 'plain price names');
    assert.deepEqual(c.times.map((t: any) => t.name), ['Mon, Wed, Fri · 7–8 am', 'Tue, Thu · 6:30–7:30 pm'], 'class times named from their details');
    assert.equal(c.times[0].seats, 12);
    assert.deepEqual(c.missingToGoLive, []);

    const site = await call('GET', '/api/public/site');
    assert.equal(site.body.onlineBooking, true, 'the website is told online payment is set up, so it shows Book buttons');
    const shown = (await siteProgrammes()).find((p) => p.slug === 'morning-flow-yoga');
    assert.ok(shown, 'on the website');
    assert.equal(shown.onlinePlans.length, 2, 'both prices can be booked');
    const options = await call('GET', '/api/public/booking/morning-flow-yoga');
    assert.equal(options.body.bookable, true);
    assert.equal(options.body.batches[0].startTime, '07:00');
  });

  it('says plainly what is missing instead of failing silently, and creates nothing', async () => {
    const res = await call('POST', '/api/classes', {
      token: manager,
      body: { name: 'Half Ready', type: 'REGULAR', discipline: 'PILATES', where: 'ONLINE', goLive: true },
    });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body.missing, ['Write a short description', 'Add a price', 'Add a class time']);
    assert.equal(await prisma.course.count({ where: { name: 'Half Ready' } }), 0);
  });

  it('a draft can be finished later and then put on the website', async () => {
    const draft = await call('POST', '/api/classes', {
      token: manager,
      body: { name: 'Evening Pilates', type: 'REGULAR', discipline: 'PILATES', where: 'ONLINE', prices: [{ durationType: 'MONTH_1', priceRupees: 2000 }] },
    });
    assert.equal(draft.status, 201);
    assert.equal(draft.body.class.status, 'DRAFT');
    const id = draft.body.class.id;
    assert.ok(!(await siteProgrammes()).some((p) => p.id === id), 'drafts are not on the website');

    const early = await call('PUT', `/api/classes/${id}/status`, { token: manager, body: { status: 'LIVE' } });
    assert.equal(early.status, 400);
    assert.deepEqual(early.body.missing, ['Write a short description', 'Add a class time']);

    await call('PUT', `/api/classes/${id}`, { token: manager, body: { description: 'Live online mat Pilates.' } });
    const time = await call('POST', `/api/classes/${id}/times`, { token: manager, body: { days: ['SAT'], startTime: '09:00', endTime: '10:00' } });
    assert.equal(time.status, 201);
    const live = await call('PUT', `/api/classes/${id}/status`, { token: manager, body: { status: 'LIVE' } });
    assert.equal(live.status, 200, JSON.stringify(live.body));
    assert.equal(live.body.class.status, 'LIVE');
    assert.ok((await siteProgrammes()).some((p) => p.id === id));
  });

  it('paused classes stay on the website without a Book button; closed ones disappear', async () => {
    const c = (await call('GET', '/api/classes', { token: manager })).body.classes.find((x: any) => x.webAddress === 'morning-flow-yoga');
    const paused = await call('PUT', `/api/classes/${c.id}/status`, { token: manager, body: { status: 'PAUSED' } });
    assert.equal(paused.body.class.status, 'PAUSED');
    const shown = (await siteProgrammes()).find((p) => p.id === c.id);
    assert.equal(shown.onlinePlans.length, 0, 'no prices to book');
    assert.equal((await call('GET', '/api/public/booking/morning-flow-yoga')).body.bookable, false);

    await call('PUT', `/api/classes/${c.id}/status`, { token: manager, body: { status: 'CLOSED' } });
    assert.ok(!(await siteProgrammes()).some((p) => p.id === c.id));
    assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: c.id } })).isActive, false, 'not offered at the desk either');

    const back = await call('PUT', `/api/classes/${c.id}/status`, { token: manager, body: { status: 'LIVE' } });
    assert.equal(back.body.class.status, 'LIVE');
  });

  it('teacher training: one deposit for the class, groups that start together', async () => {
    const bad = await call('POST', '/api/classes', {
      token: manager,
      body: { name: 'Bad Deposit TTC', type: 'TEACHER_TRAINING', discipline: 'YOGA', where: 'OFFLINE', prices: [{ durationType: 'HRS_200', priceRupees: 5000 }], depositRupees: 5000 },
    });
    assert.equal(bad.status, 400, 'the deposit must be less than the price');

    const past = await call('POST', '/api/classes', {
      token: manager,
      body: { name: 'Past TTC', type: 'TEACHER_TRAINING', discipline: 'YOGA', where: 'OFFLINE', times: [{ days: ['SAT'], startsOn: day(-3) }] },
    });
    assert.equal(past.status, 400);

    const res = await call('POST', '/api/classes', {
      token: manager,
      body: {
        name: '200-Hour Foundation TTC',
        type: 'TEACHER_TRAINING',
        discipline: 'YOGA',
        where: 'OFFLINE',
        prices: [{ durationType: 'HRS_200', priceRupees: 50000 }],
        depositRupees: 10000,
        times: [{ days: ['SAT', 'SUN'], startTime: '07:00', endTime: '13:00', seats: 15, startsOn: '2027-01-11' }],
        website: { description: 'The foundational training.' },
        goLive: true,
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const c = res.body.class;
    assert.equal(c.prices[0].depositPaise, '1000000');
    assert.equal(c.depositPaise, '1000000');
    assert.equal(c.times[0].name, 'Starts 11 Jan 2027 · Sat, Sun · 7 am–1 pm');
    assert.equal(c.times[0].startsOn, '2027-01-11');

    // A new price follows the class: same deposit, bookable straight away.
    const added = await call('POST', `/api/classes/${c.id}/prices`, { token: manager, body: { durationType: 'CUSTOM', durationValue: 75, priceRupees: 55000, name: '200 hours (weekends)' } });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const plan = await prisma.coursePlan.findFirstOrThrow({ where: { courseId: c.id, title: '200 hours (weekends)' } });
    assert.equal(plan.depositPaise, 1000000n);
    assert.equal(plan.isOnlinePurchasable, true);

    // "Add next group" = another start date.
    const next = await call('POST', `/api/classes/${c.id}/times`, { token: manager, body: { days: ['SAT', 'SUN'], startTime: '07:00', endTime: '13:00', seats: 15, startsOn: '2027-04-05' } });
    assert.equal(next.body.class.times.length, 2);

    const deposit = await call('PUT', `/api/classes/${c.id}`, { token: manager, body: { depositRupees: null } });
    assert.equal(deposit.body.class.depositPaise, null, 'back to full payment');
  });

  it('edits show on the website; times and prices in use are kept for existing students', async () => {
    const c = (await call('GET', '/api/classes', { token: manager })).body.classes.find((x: any) => x.webAddress === 'morning-flow-yoga');
    const edited = await call('PUT', `/api/classes/times/${c.times[0].id}`, { token: manager, body: { days: ['MON', 'WED', 'FRI'], startTime: '06:30', endTime: '07:30', seats: 14 } });
    assert.equal(edited.body.class.times.find((t: any) => t.id === c.times[0].id).name, 'Mon, Wed, Fri · 6:30–7:30 am');
    const wrong = await call('PUT', `/api/classes/times/${c.times[0].id}`, { token: manager, body: { days: ['MON'], startTime: '08:00', endTime: '07:00' } });
    assert.equal(wrong.status, 400);

    const student = await createStudent(admin);
    const monthPrice = c.prices.find((p: any) => p.name === '1 month');
    const e = await enroll(admin, student.id, monthPrice.id, day(1), { classTimingId: c.times[0].id });
    assert.equal(e.status, 201, JSON.stringify(e.body));
    const seats = (await call('GET', '/api/classes', { token: manager })).body.classes.find((x: any) => x.id === c.id).times.find((t: any) => t.id === c.times[0].id);
    assert.equal(seats.booked, 1, '1 of 14 booked');

    await call('DELETE', `/api/classes/prices/${monthPrice.id}`, { token: manager });
    const kept = await prisma.coursePlan.findUniqueOrThrow({ where: { id: monthPrice.id } });
    assert.equal(kept.isActive, false, 'retired, not deleted, because a student paid for it');
    assert.equal(kept.isOnlinePurchasable, false);

    const descriptionRemoved = await call('PUT', `/api/classes/${c.id}`, { token: manager, body: { description: '' } });
    assert.equal(descriptionRemoved.status, 400, 'a class on the website keeps its description');
  });

  it('copy a class (as a draft), reorder, unique names', async () => {
    const c = (await call('GET', '/api/classes', { token: manager })).body.classes.find((x: any) => x.name === '200-Hour Foundation TTC');
    const copy = await call('POST', `/api/classes/${c.id}/copy`, { token: manager, body: {} });
    assert.equal(copy.status, 201);
    assert.equal(copy.body.class.name, '200-Hour Foundation TTC (copy)');
    assert.equal(copy.body.class.status, 'DRAFT');
    assert.equal(copy.body.class.prices.length, c.prices.length);
    assert.ok(copy.body.class.times.every((t: any) => t.startsOn === null), 'start dates are left to set');

    const dup = await call('POST', '/api/classes', { token: manager, body: { ...STUDIO_CLASS, name: 'morning flow yoga' } });
    assert.equal(dup.status, 409);

    const ids = (await call('GET', '/api/classes', { token: manager })).body.classes.map((x: any) => x.id).reverse();
    assert.equal((await call('PUT', '/api/classes/order', { token: manager, body: { ids } })).status, 200);
    const after = (await call('GET', '/api/classes', { token: manager })).body.classes.map((x: any) => x.id);
    assert.deepEqual(after, ids);
  });

  it('managers can do everything here; front desk and trainers can only look', async () => {
    assert.equal((await call('GET', '/api/classes', { token: trainer })).status, 200);
    assert.equal((await call('POST', '/api/classes', { token: frontDesk, body: STUDIO_CLASS })).status, 403);
    const c = (await call('GET', '/api/classes', { token: manager })).body.classes[0];
    assert.equal((await call('PUT', `/api/classes/${c.id}/status`, { token: trainer, body: { status: 'CLOSED' } })).status, 403);
    // Managers can also sell plans online from the older Programmes screen.
    const plan = await prisma.coursePlan.findFirstOrThrow({ where: { pricePaise: { gt: 0n }, isActive: true } });
    assert.equal((await call('PUT', `/api/cms/plans/${plan.id}/online`, { token: manager, body: { isOnlinePurchasable: true } })).status, 200);
  });
});
