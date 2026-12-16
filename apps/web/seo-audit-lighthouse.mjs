// P9 — GOOGLE'S LIGHTHOUSE ON ONE PAGE OF THE CRAWL, WHEN THE OWNER PRESSES.
//
// WHAT THE ROOM ALREADY HAD, AND THE GAP. Every crawled page carries the
// crawler's own one-load lab timing (`timing`: total, first byte, and where a
// browser loaded it LCP, CLS, TBT), and the facts job (seo-google-facts.mjs)
// reads Google's CrUX field p75 for the site and its pages into
// `summary.google`. What open-seo has and we did not is Lighthouse PER PAGE:
// Google's four category scores (Performance, Accessibility, Best practices,
// SEO) and its lab metrics, for the page the owner is looking at.
//
// GOOGLE'S PAGESPEED INSIGHTS API v5 runs it. It costs us no money (Google's
// free API; a key raises the quota and is optional), and it STILL RUNS ONLY ON
// A PRESS: one GET per press of "Run Google's speed test on this page", never
// on opening a page, a sort or a page turn. Nothing is stored: the answer is
// Google's, dated, shown once.
//
// ONE PAGE OF THIS WORKSPACE'S OWN CRAWLED SITE, NEVER ANY ADDRESS. The run is
// looked up by id AND workspace (404 otherwise), and the address must be on the
// host that crawl started on (`www.` folded) — so our key is never an open
// proxy for Lighthouse runs on somebody else's site.
//
// THE KEY RIDES THE REQUEST TO GOOGLE AND NOTHING ELSE. Every refusal below is
// a fixed sentence: no error message, URL or Google body is ever echoed, so the
// key cannot reach an answer, a reason or a log line.
//
// NEVER A ZERO SCORE FOR A RUN THAT DID NOT HAPPEN. Google's weather is a 502
// with a sentence; a page Lighthouse could not measure (its `runtimeError`) is
// the same; a category Google did not score is null.
//
// This module reaches no SEO data provider (seo-money-boundary.test.ts holds
// the rule for every seo-*.mjs): its one outbound host is googleapis.com.

import { randomUUID } from 'node:crypto';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

export const PSI_URL = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
/** Lighthouse takes 10 to 30 seconds on a real page (26.5 s measured on
 * [removed when published: a note that named a real site or a private business detail] */
export const LIGHTHOUSE_TIMEOUT_MS = 60_000;

/**
 * PRESSED ON DEMAND, SO BOUNDED (scale review, R3).
 *   - A per-page cache: one page and strategy measured in the last
 *     LIGHTHOUSE_CACHE_MS is answered from that measurement, dated as it was
 *     taken. Held in this process (a serverless instance keeps its own), at most
 *     LIGHTHOUSE_CACHE_MAX entries, oldest out first.
 *   - A per-workspace cap: at most LIGHTHOUSE_PER_HOUR calls to Google an hour,
 *     counted in the database (api_audit, one row per call that reached Google,
 *     never the key), so it holds across instances. Past it: 429 with a sentence.
 */
export const LIGHTHOUSE_CACHE_MS = 15 * 60_000;
export const LIGHTHOUSE_CACHE_MAX = 500;
export const LIGHTHOUSE_PER_HOUR = 30;
export const AUDIT_OPERATION = 'seo:lighthouse';
/** One retry, only for an answer that may differ a moment later. */
const RETRYABLE = (status) => status === 429 || status >= 500;
const RETRY_WAIT_MS = 2_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const STRATEGIES = new Set(['mobile', 'desktop']);
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];
const MAX_URL = 2048;

/** Google's category id -> our field. */
const SCORE_FIELDS = { performance: 'performance', accessibility: 'accessibility', 'best-practices': 'bestPractices', seo: 'seo' };
/** Lighthouse audit id -> our lab field. */
const LAB_FIELDS = {
  lcpMs: 'largest-contentful-paint',
  cls: 'cumulative-layout-shift',
  tbtMs: 'total-blocking-time',
  ttfbMs: 'server-response-time',
  fcpMs: 'first-contentful-paint',
};

const REASONS = {
  badUrl: 'Only a page of the site this crawl read can be tested.',
  unavailable: 'Google did not answer just now, so there is no speed test result. Nothing about the page was concluded from that.',
  couldNotMeasure: 'Google’s Lighthouse could not measure this page this time, so there is no score. Nothing about the page was concluded from that.',
  capped: `This site has asked Google for ${LIGHTHOUSE_PER_HOUR} speed tests in the last hour, the most it can in an hour. Nothing was measured; try again later.`,
  notConfigured: 'Google refused the speed test for this deployment, so nothing was measured. Nothing about the page was concluded from that.',
};

/** The host a crawl started on, `www.` folded. */
export function hostOf(raw) {
  try {
    return new URL(String(raw ?? '')).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** The address to test, or null when it is not a page of this crawled site. */
export function pageOnSite(raw, siteHost) {
  if (typeof raw !== 'string' || raw === '' || raw.length > MAX_URL || !siteHost) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  return url.hostname.toLowerCase().replace(/^www\./, '') === siteHost ? url.href : null;
}

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A category score Google gave, 0–100; null when it gave none (never 0). */
function score(category) {
  const s = finite(category?.score);
  return s === null ? null : Math.round(s * 100);
}

/** Google's answer, read by name into what the room shows. */
export function lighthouseAnswer(body, { url, strategy }) {
  const lr = body?.lighthouseResult ?? {};
  const categories = lr.categories ?? {};
  const audits = lr.audits ?? {};
  const scores = Object.fromEntries(Object.entries(SCORE_FIELDS).map(([id, field]) => [field, score(categories[id])]));
  const lab = Object.fromEntries(Object.entries(LAB_FIELDS).map(([field, id]) => {
    const v = finite(audits[id]?.numericValue);
    if (v === null) return [field, null];
    return [field, field === 'cls' ? Math.round(v * 1000) / 1000 : Math.round(v)];
  }));
  return {
    url,
    strategy,
    fetchedAt: typeof lr.fetchTime === 'string' ? lr.fetchTime : (typeof body?.analysisUTCTimestamp === 'string' ? body.analysisUTCTimestamp : null),
    lighthouseVersion: typeof lr.lighthouseVersion === 'string' ? lr.lighthouseVersion : null,
    finalUrl: typeof lr.finalDisplayedUrl === 'string' ? lr.finalDisplayedUrl : (typeof lr.finalUrl === 'string' ? lr.finalUrl : null),
    scores,
    lab,
  };
}

/** One Google call: `{ status, body }`, or `{ status: 0 }` for a timeout or a dropped connection. */
async function once(fetchFn, query, timeoutMs) {
  try {
    const res = await fetchFn(`${PSI_URL}?${query}`, { signal: AbortSignal.timeout(timeoutMs) });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

/** The key this deployment asks Google with ('' for none: the free quota). */
export function lighthouseKey(env) {
  return String(env?.GOOGLE_PSI_API_KEY ?? env?.GOOGLE_CRUX_API_KEY ?? '').trim();
}

/**
 * ASK GOOGLE ONCE FOR ONE PAGE. Wave 4 shares it: the owner's press here, and
 * the speed queue's background tests (seo-speed-queue.mjs). One retry, only
 * for an answer that may differ a moment later.
 *
 * -> { status, outcome: 'ok', answer } | { status, outcome, reason }, where a
 *    refusal's outcome is 'not_configured' | 'could_not_measure' | 'google_unavailable'.
 */
export async function askLighthouse({ fetchFn = globalThis.fetch, key = '', url, strategy, timeoutMs = LIGHTHOUSE_TIMEOUT_MS, sleep }) {
  const wait = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const query = new URLSearchParams({ url, strategy });
  for (const c of CATEGORIES) query.append('category', c);
  if (key) query.set('key', key);
  let answer = await once(fetchFn, query.toString(), timeoutMs);
  if (RETRYABLE(answer.status)) {
    await wait(RETRY_WAIT_MS);
    answer = await once(fetchFn, query.toString(), timeoutMs);
  }
  const { status, body } = answer;
  if (status === 403) return { status, outcome: 'not_configured', reason: REASONS.notConfigured };
  if (status === 400) return { status, outcome: 'could_not_measure', reason: REASONS.couldNotMeasure };
  if (status !== 200 || !body?.lighthouseResult) return { status, outcome: 'google_unavailable', reason: REASONS.unavailable };
  if (body.lighthouseResult.runtimeError) return { status, outcome: 'could_not_measure', reason: REASONS.couldNotMeasure };
  return { status, outcome: 'ok', answer: lighthouseAnswer(body, { url, strategy }) };
}

/**
 * THE HOURLY CAP IS ONE COUNT, whoever asked (wave 4): the owner's presses
 * (api_audit) and the speed queue's background tests (seo_speed_items.called_at)
 * spend the same LIGHTHOUSE_PER_HOUR. Two reads, so a database without the
 * queue's table (before 0232) still counts the presses. A count that cannot be
 * read is 0: the cap guards our quota and is not a reason to refuse an owner.
 */
export async function lighthouseCallsThisHour(pool, ws) {
  const count = async (sql) => {
    try {
      const { rows } = await pool.query(sql, [ws]);
      return Number(rows[0]?.n ?? 0);
    } catch {
      return 0;
    }
  };
  const pressed = await count(`select count(*)::int as n from api_audit
      where workspace_id = $1 and operation = '${AUDIT_OPERATION}' and at > now() - interval '1 hour'`);
  const queued = await count(`select count(*)::int as n from seo_speed_items
      where workspace_id = $1 and called_at > now() - interval '1 hour'`);
  return pressed + queued;
}

/**
 * Wave 4 — A PRESSED ANSWER IS KEPT, so the site-wide speed table (Site audit ›
 * Speed) shows it without asking Google again. The lab columns only: field
 * data the queue read for the page stays as it was. Best effort — a row that
 * cannot be written (0232 not applied yet) never fails the owner's answer.
 */
export async function storeLabAnswer(pool, ws, a) {
  try {
    await pool.query(
      `insert into seo_speed_results (workspace_id, url, strategy, measured_at, performance, accessibility,
              best_practices, seo, lcp_ms, cls, tbt_ms, ttfb_ms, fcp_ms, lighthouse_version, final_url, updated_at)
       values ($1, $2, $3, coalesce($4::timestamptz, now()), $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, now())
       on conflict (workspace_id, url, strategy) do update set
         measured_at = excluded.measured_at, performance = excluded.performance,
         accessibility = excluded.accessibility, best_practices = excluded.best_practices, seo = excluded.seo,
         lcp_ms = excluded.lcp_ms, cls = excluded.cls, tbt_ms = excluded.tbt_ms, ttfb_ms = excluded.ttfb_ms,
         fcp_ms = excluded.fcp_ms, lighthouse_version = excluded.lighthouse_version,
         final_url = excluded.final_url, updated_at = now()`,
      [ws, a.url, a.strategy, a.fetchedAt, a.scores.performance, a.scores.accessibility, a.scores.bestPractices,
        a.scores.seo, a.lab.lcpMs, a.lab.cls, a.lab.tbtMs, a.lab.ttfbMs, a.lab.fcpMs, a.lighthouseVersion, a.finalUrl],
    );
  } catch {
    // Kept for the table when it can be; the owner's answer does not wait on it.
  }
}

/**
 * GET /seo/audit/lighthouse?ws=&run=<seo_audit_runs.id>&url=&strategy=mobile|desktop
 *
 * -> 200 { url, strategy, fetchedAt, lighthouseVersion, finalUrl,
 *          scores: { performance, accessibility, bestPractices, seo },  // 0–100 or null
 *          lab: { lcpMs, cls, tbtMs, ttfbMs, fcpMs } }                   // null when absent
 *
 * 400 for a bad run id, a missing or off-site address, a strategy that is not
 * mobile or desktop; 404 for a run that is not this workspace's; 502 when
 * Google does not answer or could not measure the page; 503 when Google refuses
 * this deployment's key.
 */
export function createAuditLighthouseRoute({
  pool,
  env,
  fetchFn = globalThis.fetch,
  timeoutMs = LIGHTHOUSE_TIMEOUT_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };
  const key = lighthouseKey(env);
  /** `${url}|${strategy}` → { at, answer } */
  const cache = new Map();
  const cached = (k, now) => {
    const hit = cache.get(k);
    if (!hit) return null;
    if (now - hit.at > LIGHTHOUSE_CACHE_MS) { cache.delete(k); return null; }
    return hit.answer;
  };
  const remember = (k, answer, now) => {
    cache.set(k, { at: now, answer });
    while (cache.size > LIGHTHOUSE_CACHE_MAX) cache.delete(cache.keys().next().value);
  };
  async function recordCall(ws, status, durationMs) {
    try {
      await pool.query(
        `insert into api_audit (id, credential, workspace_id, surface, operation, status, duration_ms)
         values ($1::uuid, 'seo-service', $2::uuid, 'http', $3, $4, $5)`,
        [randomUUID(), ws, AUDIT_OPERATION, status, durationMs],
      );
    } catch {
      // The cap is a guard on our quota; a row that could not be written is not a reason to fail the answer.
    }
  }

  return async function handleAuditLighthouse(res, ws, params) {
    const runId = params.get('run') ?? '';
    if (!UUID_RE.test(runId)) return json(res, 400, { error: 'bad_run' });
    const strategy = params.get('strategy') ?? 'mobile';
    if (!STRATEGIES.has(strategy)) return json(res, 400, { error: 'bad_query', field: 'strategy' });
    const asked = params.get('url');
    if (asked === null) return json(res, 400, { error: 'bad_query', field: 'url', reason: REASONS.badUrl });

    const { rows } = await pool.query(
      `select summary -> 'run' ->> 'startUrl' as start_url
         from seo_audit_runs where id = $1 and workspace_id = $2`,
      [runId, ws],
    );
    if (!rows[0]) return json(res, 404, { error: 'not_found' });
    const url = pageOnSite(asked, hostOf(rows[0].start_url));
    if (!url) return json(res, 400, { error: 'bad_query', field: 'url', reason: REASONS.badUrl });

    const cacheKey = `${url}|${strategy}`;
    const hit = cached(cacheKey, Date.now());
    if (hit) return json(res, 200, hit);
    if ((await lighthouseCallsThisHour(pool, ws)) >= LIGHTHOUSE_PER_HOUR) return json(res, 429, { error: 'capped', reason: REASONS.capped });
    const started = Date.now();
    const google = await askLighthouse({ fetchFn, key, url, strategy, timeoutMs, sleep });
    await recordCall(ws, google.status, Date.now() - started);
    if (google.outcome === 'not_configured') return json(res, 503, { error: 'not_configured', reason: google.reason });
    if (google.outcome !== 'ok') return json(res, 502, { error: google.outcome, reason: google.reason });
    remember(cacheKey, google.answer, Date.now());
    await storeLabAnswer(pool, ws, google.answer);
    return json(res, 200, google.answer);
  };
}
