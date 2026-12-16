import { assertSameOrigin } from './_lib/require-session.mjs';
import { json } from './_lib/respond.mjs';
import { workspacePool } from './_lib/workspace-key.mjs';
import { UUID_RE } from './_lib/db.mjs';
import { isFlagOn } from './_lib/flags.mjs';

/** CVL-567: scan-account-link.ts SCAN_EMAIL_ACCOUNT_FLAG (this door cannot import it; scan-email.test.mjs pins it). */
export const SCAN_EMAIL_ACCOUNT_FLAG = 'scan_email_account';

/**
 * POST /api/scan-email — "Email me when it's ready", from the free scan page
 * (SEO-1 story 33, the owner's criterion 4; migration 0207), and "Send me this
 * report" under a finished result (CVL-508).
 *
 *   body   { scanId, email, page?, captcha_token? }   page: the scan page that asks, /seo-audit when absent;
 *                               captcha_token: Cloudflare Turnstile's, once the door has asked for it
 *   202    { status: 'queued' }    also for a repeat, so the answer says nothing about who asked
 *   400    { error }            not a scan id, no such scan, not an address, a domain that takes no mail, not JSON
 *   400    { error, code: 'captcha_required', site_key }   no token Cloudflare accepts (CVL-988)
 *   409    { error }            the scan ended without a result (failed, cancelled, interrupted)
 *   403    cross-origin         only convertlyft.example's own page may ask (and a
 *                               request with neither Origin nor Sec-Fetch-Site)
 *   429    { error }            too many from this address or this IP (the
 *                               whole door's hourly ceiling answers 202 queued)
 *   503    { error }            the database could not be reached
 *   503    { error, code: 'email_unavailable' }   production without the Turnstile keys: shut, never unchecked
 *
 * GET /api/scan-email?capability — { pages }: the scan pages that may ask now
 * (CVL-604 PR 6). /agent-readiness and /webmcp are listed, and their requests
 * taken, only while the runtime flag scan_email_more_pages is on (default
 * OFF); their field shows only when this lists them.
 *
 * Nothing is sent here: the request is stored, and the scan-report-email cron
 * sends the one email when the scan finishes (on its next pass, for a scan
 * already done). Every rule about the row (the
 * limits, once per address per scan, how long the address is kept) lives in
 * packages/db/src/scan-report-email.ts, bundled into staging/vendor/db, so this
 * door and the cron read one definition.
 *
 * SAME ORIGIN ONLY. The pages that ask are convertlyft.example's scan pages; a form on
 * any other site could otherwise spend the limits mailing strangers. The IP is
 * the platform's (x-real-ip), never the client-writable X-Forwarded-For, and
 * only its hash is stored.
 */

/** 4096, not 2048 (CVL-988): a Turnstile token alone may be 2,048 characters. */
const MAX_BODY = 4096;
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

let runtimeOverride = null;
/** Test seam: { requestScanEmail, pages, morePages, driver, scanStatus, hashKey, env, fetch, mailDns } — null to restore.
 *  `env` is what the person check reads (TURNSTILE_SECRET_KEY, TURNSTILE_SITE_KEY, VERCEL_ENV): absent, none. */
export function setScanEmailRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

let moduleCache = null;
let spiderCache = null;
async function loadRuntime() {
  if (runtimeOverride) return runtimeOverride;
  if (!moduleCache) moduleCache = await import('../vendor/db/scan-report-email.mjs');
  if (!spiderCache) spiderCache = await import('../vendor/web/seo-spider-client.mjs');
  const pool = workspacePool();
  const { scanStateFromStatus, scanStateFromError } = moduleCache;
  const spider = spiderCache;
  return {
    requestScanEmail: moduleCache.requestScanEmail,
    // CVL-990: whether the address's domain can receive mail, asked of the platform's DNS (packages/db mail-domain.ts).
    mailDns: moduleCache.SYSTEM_MAIL_DNS,
    pages: moduleCache.SCAN_EMAIL_PAGES,
    morePages: async () => (pool ? isFlagOn(pool, 'scan_email_more_pages') : false),
    driver: pool ? pgDriver(pool) : null,
    env: process.env,
    fetch: globalThis.fetch,
    // CVL-567: whether the email it asks for will carry the free-account link (the cron mints on the same flag).
    accountLinks: (driver) => isFlagOn(driver, SCAN_EMAIL_ACCOUNT_FLAG),
    // The key for the two fingerprints (0207). The database password: the door
    // already holds it, and a copy of the table without it cannot be matched
    // against a list of addresses.
    hashKey: process.env.CONVERTLYFT_DB_PASSWORD,
    // The crawler's word on the scan, through the same mapping the cron uses.
    scanStatus: async (scanId) => {
      try {
        return scanStateFromStatus(await spider.spiderStatus(process.env, { ws: spider.PUBLIC_SCAN_TENANT, runId: scanId })).status;
      } catch (error) {
        return scanStateFromError(error).status;
      }
    },
  };
}

/** The `PgDriver` shape packages/db writes against, over a `pg` pool — the
 *  same one gate.mjs builds. `requestScanEmail` needs `transaction`: its
 *  advisory locks hold only inside one. Exported for its test. */
export function pgDriver(pool) {
  const over = (client) => ({
    query: async (sql, params = []) => (await client.query(sql, params)).rows,
    exec: async (sql, params = []) => { await client.query(sql, params); },
    transaction: () => { throw new Error('nested transactions are not supported'); },
  });
  return {
    ...over(pool),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(over(client));
        await client.query('COMMIT');
        return out;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

function clientIp(req) {
  const h = req.headers ?? {};
  return String(h['x-real-ip'] ?? h['cf-connecting-ip'] ?? 'unknown');
}

/** Cloudflare's word on one Turnstile token (the app's sign-in reads it the same way: .archive/web/lib/turnstile.ts).
 *  Fails closed: no token, a refused one, an unreadable answer or an unreachable Cloudflare are all false. */
async function turnstileAccepts(secret, token, ip, fetcher) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  try {
    const res = await fetcher(SITEVERIFY, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token, ...(ip === 'unknown' ? {} : { remoteip: ip }) }).toString(),
      signal: AbortSignal.timeout(5_000),
    });
    return (await res.json())?.success === true;
  } catch {
    return false;
  }
}

function readRawBody(req, max) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      size += buf.length;
      if (size > max) return finish(null);
      chunks.push(buf);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
  });
}

export default async function handler(req, res) {
  const method = (req.method ?? 'POST').toUpperCase();
  if (method === 'GET' && new URL(req.url ?? '/', 'http://x').searchParams.has('capability')) {
    const { pages = ['/seo-audit'], morePages = async () => false } = await loadRuntime();
    return json(res, 200, { pages: (await morePages()) ? pages : ['/seo-audit'] }, { 'cache-control': 'public, max-age=60, s-maxage=60' });
  }
  if (method !== 'POST') return json(res, 405, { error: 'this endpoint answers POST' }, { allow: 'POST' });

  const refused = assertSameOrigin(req);
  if (refused) return json(res, refused.status, { error: refused.error });
  // assertSameOrigin only refuses a header that is present. A browser's fetch
  // POST always carries Origin or Sec-Fetch-Site, so a request with neither is
  // a script, not the page: refused. (Binding the request to the browser that
  // started the scan is not possible here: the page starts the scan on the
  // crawler's own origin, which this server never sees.)
  const h = req.headers ?? {};
  if (h.origin == null && h['sec-fetch-site'] == null) {
    return json(res, 403, { error: 'cross-site state change rejected' });
  }

  const raw = await readRawBody(req, MAX_BODY);
  let body;
  try {
    body = raw ? JSON.parse(raw.toString('utf8')) : null;
  } catch {
    body = null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json(res, 400, { error: 'Send { scanId, email }.' });
  }

  const { requestScanEmail, driver, scanStatus, hashKey, accountLinks, morePages = async () => false, env = {}, fetch: fetcher, mailDns } = await loadRuntime();
  // CVL-988 (incident CVA-233): A PERSON CHECK BEFORE ANYTHING IS READ OR STORED. Origin and Sec-Fetch-Site are a
  // browser's word, which a script writes too, and per-IP limits do not hold against an actor rotating addresses.
  // Off outside production while its keys are not set (a preview, a laptop); production without them is shut.
  const secret = env.TURNSTILE_SECRET_KEY?.trim();
  const siteKey = env.TURNSTILE_SITE_KEY?.trim();
  if (!secret || !siteKey) {
    if (env.VERCEL_ENV === 'production') {
      console.error('[cvl-scan-email] TURNSTILE_SECRET_KEY or TURNSTILE_SITE_KEY is not set: the door is shut');
      return json(res, 503, { error: 'Emailing the result is not available just now.', code: 'email_unavailable' });
    }
  } else if (!(await turnstileAccepts(secret, body.captcha_token, clientIp(req), fetcher))) {
    return json(res, 400, { error: 'Please confirm you are a person, then try again.', code: 'captcha_required', site_key: siteKey });
  }
  if (!driver) return json(res, 503, { error: 'We could not save that just now. Try again in a moment.' });
  // CVL-604 PR 6: another scan page's request is new mail, taken only while its flag is on. Which pages exist is
  // requestScanEmail's rule (SCAN_EMAIL_PAGES).
  if (body.page !== undefined && body.page !== '/seo-audit' && !(await morePages())) {
    return json(res, 400, { error: 'That page cannot ask for an email.' });
  }

  // A SCAN RUNNING OR DONE (CVL-508: the box stays under the result, and 0 of
  // 25 visitors who saw the result left an address while it hid). A scan that
  // ended without a result has nothing to send. A done scan's link is
  // shareable by design, so anyone holding it can ask, as anyone can start a
  // scan and type a stranger's address: the limits per IP, per address and for
  // the whole door (scan-report-email.ts) bound both.
  if (typeof body.scanId !== 'string' || !UUID_RE.test(body.scanId)) {
    return json(res, 400, { error: 'That does not look like a scan.' });
  }
  let status;
  try {
    status = await scanStatus(body.scanId);
  } catch {
    return json(res, 503, { error: 'We could not reach the scanner just now. Try again in a moment.' });
  }
  if (status === 'missing') return json(res, 400, { error: 'That scan does not exist.' });
  if (status !== 'running' && status !== 'done') return json(res, 409, { error: 'This scan ended without a result, so there is nothing to send.' });

  let outcome;
  try {
    outcome = await requestScanEmail(driver, { scanId: body.scanId, email: body.email, ip: clientIp(req), hashKey, page: body.page, mailDns });
  } catch (cause) {
    console.error('[cvl-scan-email] write failed:', cause);
    return json(res, 503, { error: 'We could not save that just now. Try again in a moment.' });
  }
  if (outcome.status === 'invalid') return json(res, 400, { error: outcome.reason });
  if (outcome.status === 'limited') {
    return json(res, 429, { error: 'That is a lot of requests. Try again later.' }, { 'retry-after': String(outcome.retryAfterSeconds) });
  }
  // CVL-567: the page's note says the address is kept with the link only while the link is on (a read; off on error).
  // Off, the answer is exactly as before.
  const account = (await Promise.resolve(accountLinks?.(driver)).catch(() => false)) === true ? { account: true } : {};
  if (outcome.status === 'full') {
    console.warn('[cvl-scan-email] the hourly ceiling is reached: request not stored');
    return json(res, 202, { status: 'queued', ...account });
  }
  return json(res, 202, { status: outcome.status, ...account });
}
