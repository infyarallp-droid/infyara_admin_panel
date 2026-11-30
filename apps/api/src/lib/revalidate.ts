import { SignJWT } from 'jose';
import type { WebsiteRefresh } from '@moksha/shared';
import { env } from './env.js';

// After an admin publishes content, tell the website to refresh its cached pages
// (Next.js on-demand revalidation). The result goes back to the admin panel, so a broken
// connection shows up right away instead of only in the server log. A failure is never
// fatal: the website also refreshes on its own every 5 minutes.

/** Changes within this window share one refresh call (e.g. a burst of edits). */
const BATCH_MS = 300;
/** How long the website may take to answer before the refresh counts as failed. */
const TIMEOUT_MS = 8_000;

// In-process caches of website content (e.g. the chatbot's) register here to be dropped on publish.
const contentListeners = new Set<() => void>();
export function onContentChange(listener: () => void): void {
  contentListeners.add(listener);
}

/** Settings the instant refresh needs that are empty on this server (names only, never values). */
export function missingRefreshSettings(): string[] {
  const missing: string[] = [];
  if (!env.WEBSITE_URL) missing.push('WEBSITE_URL');
  if (!env.WEBSITE_REVALIDATE_SECRET) missing.push('WEBSITE_REVALIDATE_SECRET');
  return missing;
}

/** Ask the website to refresh once, and work out from its answer whether that really happened. */
async function callWebsite(reason: string): Promise<WebsiteRefresh> {
  const started = Date.now();
  const ms = () => Date.now() - started;
  let res: Response;
  try {
    res = await fetch(`${env.WEBSITE_URL!.replace(/\/+$/, '')}/api/revalidate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-revalidate-secret': env.WEBSITE_REVALIDATE_SECRET! },
      body: JSON.stringify({ reason }),
      // Never forward the secret to wherever a redirect points; report the redirect instead.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const name = (err as Error).name;
    return { status: 'failed', problem: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable', ms: ms() };
  }
  if (res.status === 401 || res.status === 403) return { status: 'failed', problem: 'secret_rejected', httpStatus: res.status, ms: ms() };
  if (res.status >= 300 && res.status < 400) {
    return { status: 'failed', problem: 'not_website', httpStatus: res.status, redirectTo: res.headers.get('location') ?? undefined, ms: ms() };
  }
  // The Moksha website answers exactly { ok: true, revalidated: 'cms' }. A "200 OK" without it
  // (a parked domain's page, another site) means WEBSITE_URL points somewhere else.
  const body = (await res.json().catch(() => null)) as { ok?: unknown; revalidated?: unknown } | null;
  if (res.ok && body?.ok === true && body.revalidated === 'cms') return { status: 'refreshed', ms: ms() };
  if (res.ok || res.status === 404 || res.status === 405) return { status: 'failed', problem: 'not_website', httpStatus: res.status, ms: ms() };
  return { status: 'failed', problem: 'http_error', httpStatus: res.status, ms: ms() };
}

function logResult(result: WebsiteRefresh) {
  if (result.status === 'failed') {
    console.error(`[revalidate] website refresh failed: ${result.problem}${result.httpStatus ? ` (HTTP ${result.httpStatus})` : ''}`);
  }
}

let warnedNotConfigured = false;
let batch: { timer?: NodeJS.Timeout; reasons: Set<string>; promise: Promise<WebsiteRefresh>; resolve: (r: WebsiteRefresh) => void } | null = null;

/**
 * Tell the website that published content changed. Resolves with what happened (never rejects);
 * callers within BATCH_MS of each other share one call to the website.
 */
export function revalidateWebsite(reason: string): Promise<WebsiteRefresh> {
  for (const listener of contentListeners) listener();
  const missing = missingRefreshSettings();
  if (missing.length) {
    if (!warnedNotConfigured) {
      warnedNotConfigured = true;
      console.warn(`[revalidate] ${missing.join(' and ')} not set — the website picks up published changes only every 5 minutes`);
    }
    return Promise.resolve({ status: 'not_configured', missing });
  }
  if (!batch) {
    let resolve!: (r: WebsiteRefresh) => void;
    const promise = new Promise<WebsiteRefresh>((r) => (resolve = r));
    batch = { reasons: new Set(), promise, resolve };
  }
  const current = batch;
  current.reasons.add(reason);
  if (current.timer) clearTimeout(current.timer);
  current.timer = setTimeout(() => {
    if (batch === current) batch = null;
    void callWebsite([...current.reasons].join(', ')).then((result) => {
      logResult(result);
      current.resolve(result);
    });
  }, BATCH_MS);
  return current.promise;
}

/** "Test website connection": one immediate refresh call, outside any batch. */
export async function checkWebsiteRefresh(): Promise<WebsiteRefresh> {
  const missing = missingRefreshSettings();
  if (missing.length) return { status: 'not_configured', missing };
  const result = await callWebsite('connection test');
  logResult(result);
  return result;
}

/** A short-lived token the website accepts to show unpublished drafts (signed with the shared service key). */
export async function previewToken(): Promise<string> {
  return new SignJWT({ scope: 'preview' })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience('moksha-website-preview')
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(new TextEncoder().encode(env.WEBSITE_SERVICE_KEY));
}
