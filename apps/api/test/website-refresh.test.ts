// Website refresh: after a change, the API asks the website to refresh its cached pages and tells
// the admin panel what happened — including the silent failures that used to leave the website up
// to 5 minutes behind (settings missing, wrong address, secret mismatch).
import './setup.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { before, describe, it } from 'node:test';
import { call, resetDatabase, tokenFor } from './helpers.js';

const { env } = await import('../src/lib/env.js');

const SECRET = 'test-revalidate-secret-0123456789';

// A stand-in for the website's /api/revalidate route, plus the wrong things that can sit at WEBSITE_URL.
let mode: 'website' | 'parked' | 'not-found' | 'redirect' | 'error' = 'website';
const received: { secret: string | undefined; reason: string | undefined }[] = [];
const site = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    received.push({ secret: req.headers['x-revalidate-secret'] as string | undefined, reason: raw ? JSON.parse(raw).reason : undefined });
    if (mode === 'parked') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<!DOCTYPE html><html><head><script>window.onload=function(){window.location.href="/lander"}</script></head></html>');
    }
    if (mode === 'redirect') {
      res.writeHead(308, { location: 'https://www.example.org/api/revalidate' });
      return res.end();
    }
    if (mode === 'error') {
      res.writeHead(500);
      return res.end();
    }
    if (mode === 'not-found' || req.url !== '/api/revalidate') {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(req.headers['x-revalidate-secret'] === SECRET ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.headers['x-revalidate-secret'] === SECRET ? { ok: true, revalidated: 'cms', at: new Date().toISOString() } : { ok: false }));
  });
});
await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
site.unref();
const SITE_URL = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

const connectTo = (url: string | undefined, secret: string | undefined) => {
  env.WEBSITE_URL = url;
  env.WEBSITE_REVALIDATE_SECRET = secret;
};

let admin: string;
let manager: string;
let frontDesk: string;

before(async () => {
  await resetDatabase();
  admin = await tokenFor('ADMIN');
  manager = await tokenFor('MANAGER');
  frontDesk = await tokenFor('FRONT_DESK');
});

async function publishHero(title: string) {
  const current = await call('GET', '/api/cms/blocks/home.hero', { token: admin });
  const res = await call('PUT', '/api/cms/blocks/home.hero', { token: admin, body: { data: { ...current.body.draft, title }, publish: true } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}
const check = async () => {
  const res = await call('POST', '/api/system/website-check', { token: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};

describe('Website refresh', () => {
  it('says when instant refresh is not set up, naming the missing settings', async () => {
    connectTo(undefined, undefined);
    const published = await publishHero('Breathe with us');
    assert.deepEqual(published.website, { status: 'not_configured', missing: ['WEBSITE_URL', 'WEBSITE_REVALIDATE_SECRET'] });

    connectTo(SITE_URL, undefined);
    assert.deepEqual((await check()).result, { status: 'not_configured', missing: ['WEBSITE_REVALIDATE_SECRET'] });
  });

  it('reports a refresh that worked, and sends the website the shared secret', async () => {
    connectTo(SITE_URL, SECRET);
    mode = 'website';
    received.length = 0;
    const published = await publishHero('Come home to your breath');
    assert.equal(published.website.status, 'refreshed');
    assert.equal(received.length, 1);
    assert.equal(received[0].secret, SECRET);
    assert.equal(received[0].reason, 'content:home.hero');

    const faq = await call('POST', '/api/cms/faqs', { token: manager, body: { question: 'Do I need my own mat?', answer: 'Mats are provided at the studio.' } });
    assert.equal(faq.body.website.status, 'refreshed');

    const { websiteUrl, result } = await check();
    assert.equal(websiteUrl, SITE_URL);
    assert.equal(result.status, 'refreshed');
  });

  it('explains each way the connection can fail, without revealing the secret', async () => {
    connectTo(SITE_URL, 'not-the-website-secret');
    mode = 'website';
    let body = await check();
    assert.equal(body.result.problem, 'secret_rejected');
    assert.equal(body.result.httpStatus, 401);
    assert.ok(!JSON.stringify(body).includes('not-the-website-secret'), 'the secret never goes back to the browser');

    connectTo(SITE_URL, SECRET);
    mode = 'parked'; // a domain not yet connected to the website: "200 OK", but a parking page
    assert.deepEqual(
      { status: (body = await check()).result.status, problem: body.result.problem, httpStatus: body.result.httpStatus },
      { status: 'failed', problem: 'not_website', httpStatus: 200 },
    );

    mode = 'not-found';
    assert.equal((await check()).result.problem, 'not_website');

    mode = 'redirect';
    received.length = 0;
    body = await check();
    assert.equal(body.result.problem, 'not_website');
    assert.equal(body.result.redirectTo, 'https://www.example.org/api/revalidate');
    assert.equal(received.length, 1, 'the redirect is reported, not followed (the secret is not forwarded)');

    mode = 'error';
    body = await check();
    assert.equal(body.result.problem, 'http_error');
    assert.equal(body.result.httpStatus, 500);

    connectTo('http://127.0.0.1:9', SECRET); // nothing listens here
    assert.equal((await check()).result.problem, 'unreachable');
  });

  it('still saves and publishes when the website cannot be refreshed', async () => {
    connectTo(SITE_URL, SECRET);
    mode = 'parked';
    const published = await publishHero('Steady body, quiet mind');
    assert.equal(published.website.status, 'failed');
    assert.equal(published.website.problem, 'not_website');
    const live = await call('GET', '/api/public/site');
    assert.equal(live.body.blocks['home.hero'].title, 'Steady body, quiet mind');
  });

  it('a burst of changes shares one refresh; wait=0 skips the wait but still refreshes', async () => {
    connectTo(SITE_URL, SECRET);
    mode = 'website';
    received.length = 0;
    const faq = (q: string) => call('POST', '/api/cms/faqs', { token: admin, body: { question: q, answer: 'Yes, everyone is welcome.' } });
    const burst = await Promise.all([faq('Can beginners join?'), faq('Can seniors join?'), faq('Can teenagers join?')]);
    assert.deepEqual(burst.map((r) => r.body.website.status), ['refreshed', 'refreshed', 'refreshed']);
    assert.equal(received.length, 1, 'one call to the website for the whole burst');

    received.length = 0;
    const quick = await call('POST', '/api/cms/faqs?wait=0', { token: admin, body: { question: 'Is there parking?', answer: 'Yes, outside the studio.' } });
    assert.equal(quick.status, 201);
    assert.equal(quick.body.website, undefined, 'answered without waiting for the website');
    for (let i = 0; i < 50 && !received.length; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(received.length, 1, 'the website was still refreshed');
  });

  it('only Super Admin and Admin can run the connection test', async () => {
    for (const token of [manager, frontDesk]) {
      assert.equal((await call('POST', '/api/system/website-check', { token })).status, 403);
    }
  });
});
