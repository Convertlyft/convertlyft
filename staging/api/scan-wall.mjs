import { clientIp, rateLimit } from './_lib/rate-limit.mjs';
import { assertSameOrigin } from './_lib/require-session.mjs';
import { json } from './_lib/respond.mjs';
import { workspacePool } from './_lib/workspace-key.mjs';
import { UUID_RE } from './_lib/db.mjs';
import { pgDriver } from './scan-email.mjs';

/**
 * /api/scan-wall — the free scan page's report of each scan request, for the
 * [removed when published: a note that named a real site or a private business detail]
 * docs/seo-s35-wall-experiment.md).
 *
 *   POST { scanId, outcome, status }  outcome accepted | cached (scanId = the crawler's run id)
 *                                     or refused (scanId null; status = the crawler's HTTP status)
 *        200 { assigned: false }                                   off, or not eligible: the page shows B
 *        200 { assigned: true, experiment_id, split }              the page computes the same arm
 *   GET  a reopened result link: the same answer from the record, nothing written
 *   400 not what the page sends · 403 cross-origin · 405 other methods · 503 no database
 *   429 more than WALL_PER_MINUTE requests a minute from one sender (CVL-990)
 *
 * Every rule lives in packages/db/src/seo-wall-experiment.ts (bundled into
 * staging/vendor/db): the request is recorded from day one (crawl_requested),
 * and while the test runs an eligible visitor is assigned ONCE
 * (experiment_assigned). The visitor is the tag's own `cvl_visitor` cookie on
 * this request — never a value in the body — and "bot" is this request's
 * user agent, so the page cannot choose its own arm.
 *
 * SAME ORIGIN ONLY: the page that reports is convertlyft.example/seo-audit.
 * Nothing it sends is personal: a run id, an outcome word, a status code.
 */

const MAX_BODY = 512;
const OUTCOMES = new Set(['accepted', 'cached', 'refused']);
/** CVL-990: requests a minute from one sender, GET and POST together. A scan is one POST; a reopened link one GET. */
export const WALL_PER_MINUTE = 20;

let runtimeOverride = null;
/** Test seam: { recordScanRequest, wallAssignmentFor, driver, workspaceId } — null to restore. */
export function setScanWallRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

let moduleCache = null;
async function loadRuntime() {
  if (runtimeOverride) return runtimeOverride;
  if (!moduleCache) moduleCache = await import('../vendor/db/seo-wall-experiment.mjs');
  const pool = workspacePool();
  return {
    recordScanRequest: moduleCache.recordScanRequest,
    wallAssignmentFor: moduleCache.wallAssignmentFor,
    driver: pool ? pgDriver(pool) : null,
    // The dogfood workspace: the module's own default.
    workspaceId: undefined,
  };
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

/**
 * CVL-990: seconds this sender has to wait, or 0. The instance's own counter first, so a flood past the limit costs the
 * database nothing; then one row in the shared api_quota table, which holds across instances (as auth/mfa.mjs counts).
 * Throws when the count cannot be kept: the door is then shut, not open.
 */
async function waitFor(driver, ip) {
  const local = rateLimit(`scan-wall:${ip}`, WALL_PER_MINUTE);
  if (!local.ok) return local.retryAfter;
  const [row] = await driver.query(
    `insert into api_quota (credential, scope, bucket, bucket_start, count)
     values ($1, '', 'minute', date_trunc('minute', now()), 1)
     on conflict (credential, scope, bucket, bucket_start) do update set count = api_quota.count + 1
     returning count`,
    [`scan-wall:${ip}`],
  );
  // ponytail: the wait is read off this instance's clock, the bucket is the database's minute: a second or two apart.
  return Number(row.count) > WALL_PER_MINUTE ? 60 - new Date().getUTCSeconds() : 0;
}

/** The body the page sends, or null for anything else. */
export function parseReport(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { scanId, outcome, status } = body;
  if (!OUTCOMES.has(outcome)) return null;
  if (!Number.isInteger(status) || status < 100 || status > 599) return null;
  if (outcome === 'refused') return scanId === null || scanId === undefined ? { scanId: null, outcome, status } : null;
  return typeof scanId === 'string' && UUID_RE.test(scanId) ? { scanId, outcome, status } : null;
}

export default async function handler(req, res) {
  const method = (req.method ?? 'POST').toUpperCase();
  if (method !== 'POST' && method !== 'GET') return json(res, 405, { error: 'this endpoint answers GET and POST' }, { allow: 'GET, POST' });

  const refused = assertSameOrigin(req);
  if (refused) return json(res, refused.status, { error: refused.error });

  let report = null;
  if (method === 'POST') {
    const raw = await readRawBody(req, MAX_BODY);
    let body;
    try {
      body = raw ? JSON.parse(raw.toString('utf8')) : null;
    } catch {
      body = null;
    }
    report = parseReport(body);
    if (!report) return json(res, 400, { error: 'Send { scanId, outcome, status }.' });
  }

  const { recordScanRequest, wallAssignmentFor, driver, workspaceId } = await loadRuntime();
  if (!driver) return json(res, 503, { error: 'unavailable' });
  // CVL-990: counted here, after the two refusals above that touch no database, so a flood of those costs it nothing.
  let wait;
  try {
    wait = await waitFor(driver, clientIp(req));
  } catch (cause) {
    console.error('[cvl-scan-wall] the request counter failed, refusing:', cause);
    return json(res, 503, { error: 'unavailable' });
  }
  if (wait > 0) return json(res, 429, { error: 'too many requests' }, { 'retry-after': String(wait) });

  const cookieHeader = req.headers?.cookie ?? null;
  const userAgent = String(req.headers?.['user-agent'] ?? '');
  let answer;
  try {
    answer = report
      ? await recordScanRequest(driver, { workspaceId, cookieHeader, userAgent, scanId: report.scanId, outcome: report.outcome, httpStatus: report.status })
      : await wallAssignmentFor(driver, { workspaceId, cookieHeader, userAgent });
  } catch (cause) {
    console.error('[cvl-scan-wall] failed:', cause);
    return json(res, 503, { error: 'unavailable' });
  }
  // Per visitor, never cached: the answer depends on the cookie.
  return json(res, 200, answer, { 'cache-control': 'no-store' });
}
