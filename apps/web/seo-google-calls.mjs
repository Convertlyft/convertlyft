// S20 — THE TWO GOOGLE CALLS THE SPIDER CANNOT MAKE: URL Inspection and CrUX.
//
// The SEO spider is credential-free by design, so every Google call about a
// crawl is made here and its answer posted to the spider
// (apps/web/seo-google-facts.mjs). This module is the calls and nothing else:
// one request, a bounded retry, and an answer that is either Google's word or
// null WITH the reason. Never `false`: a call that could not look has no
// verdict, and saying "not indexed" off a timeout is a claim about the
// customer's site made out of our own weather.
//
// WHAT GOOGLE DOCUMENTS, and every number below is theirs:
//
//   URL Inspection — POST searchconsole.googleapis.com/v1/urlInspection/
//     index:inspect { inspectionUrl, siteUrl }, scope webmasters(.readonly)
//     (developers.google.com/webmaster-tools/v1/urlInspection.index/inspect).
//     Quota: 2,000 queries per day and 600 per minute PER SITE
//     (developers.google.com/webmaster-tools/limits). Verdicts are PASS
//     ("Valid"), FAIL ("Error"), NEUTRAL ("Excluded"), and two that say
//     nothing: VERDICT_UNSPECIFIED ("Unknown verdict") and PARTIAL ("Reserved,
//     no longer in use") — those two become null with a reason.
//   CrUX — POST chromeuxreport.googleapis.com/v1/records:queryRecord?key=…,
//     "requires a Google Cloud API key"; "limited to 150 queries per minute per
//     Google Cloud project"; p75 is an integer in ms for LCP and INP and a
//     two-decimal string for CLS; no data answers 404 "chrome ux report data
// [removed when published: a note that named a real site or a private business detail]
//     NOT PageSpeed Insights: Google's own PSI page says its real-world CrUX
//     data "will soon be discontinued" from that API in favour of this one.
//
// The Inspection call rides the customer's Search Console connection (the
// Pipedream proxy transport, as every Search Console read does); CrUX needs no
// customer grant, only an API key on our project, and is skipped with a named
// reason when none is configured.

export const INSPECT_URL = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';
export const CRUX_URL = 'https://chromeuxreport.googleapis.com/v1/records:queryRecord';

/** The bounded retry: up to this many retries after the first call, only for
 *  a timeout, a 429 or a 5xx — the answers that may differ a moment later. */
export const CALL_RETRIES = 2;
/** Our ceiling on one call. Not Google's number; a call longer than this is
 *  recorded as 'timeout' rather than holding the whole pass. */
export const CALL_TIMEOUT_MS = 20_000;
/** Backoff before retry n (0-based): 1 s, then 2 s. */
export const RETRY_BASE_MS = 1_000;

const VERDICTS = new Set(['PASS', 'FAIL', 'NEUTRAL']);
const CRUX_METRICS = ['largest_contentful_paint', 'interaction_to_next_paint', 'cumulative_layout_shift'];

/**
 * @typedef {{ retries?: number, timeoutMs?: number, sleep?: (ms: number) => Promise<void> }} CallOptions
 */

class GoogleCallTimeout extends Error {
  constructor() { super('the call did not answer in time'); this.name = 'GoogleCallTimeout'; }
}

/** The HTTP status in our transports' error messages ("... responded 429 (TOKEN)"). */
function statusOf(error) {
  const m = /responded (\d{3})/.exec(String(error?.message ?? ''));
  return m ? Number(m[1]) : null;
}

/** CVL-462 row 22 (REA F07): the attempt is ABORTED when the timer fires, not just raced and left
 *  running — a retry must not leave the first request still spending Google's quota. */
function withTimeout(start, ms) {
  const attempt = new AbortController();
  let timer;
  return Promise.race([
    Promise.resolve().then(() => start(attempt.signal)),
    new Promise((_, reject) => { timer = setTimeout(() => { attempt.abort(); reject(new GoogleCallTimeout()); }, ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * One call with the bounded retry. `{ ok: true, body, calls }`, or
 * `{ ok: false, reason, status, calls }` where `reason` is a kebab-case word
 * and never a vendor message (an error body can quote anything).
 * `calls` counts every attempt: each one is a query against Google's quota.
 *
 * @param {(signal: AbortSignal) => Promise<any>} fn  told to stop when its attempt times out
 * @param {CallOptions} [options]
 */
export async function callWithRetry(fn, { retries = CALL_RETRIES, timeoutMs = CALL_TIMEOUT_MS, sleep } = {}) {
  const wait = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let calls = 0;
  for (let attempt = 0; ; attempt++) {
    calls++;
    try {
      return { ok: true, body: await withTimeout(fn, timeoutMs), calls };
    } catch (error) {
      const timedOut = error instanceof GoogleCallTimeout;
      const status = timedOut ? null : statusOf(error);
      const retryable = timedOut || status === 429 || (status !== null && status >= 500);
      if (retryable && attempt < retries) { await wait(RETRY_BASE_MS * 2 ** attempt); continue; }
      const reason = timedOut ? 'timeout'
        : status === 429 ? 'rate-limited'
          : status !== null && status >= 500 ? 'server-error'
            : status !== null ? `refused-${status}`
              : 'transport-error';
      return { ok: false, reason, status, calls };
    }
  }
}

/** Whether `url` is under the Search Console property `siteUrl` — Google
 *  inspects only URLs "under the property specified in siteUrl". A domain
 *  property covers its host and every subdomain; a URL-prefix property covers
 *  URLs that start with it. Asked first, so an outside URL costs no call. */
export function underProperty(siteUrl, url) {
  if (siteUrl.startsWith('sc-domain:')) {
    const domain = siteUrl.slice('sc-domain:'.length).toLowerCase();
    let host;
    try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
    return host === domain || host.endsWith(`.${domain}`);
  }
  return url.startsWith(siteUrl);
}

const httpUrl = (v) => (typeof v === 'string' && /^https?:\/\//i.test(v) && v.length <= 2048 ? v : null);
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
const nullVerdict = (url, reason) => ({
  url, verdict: null, coverageState: null, googleCanonical: null, userCanonical: null, reason,
});

/**
 * Inspect one URL. `{ result, calls }`: `result` is the spider's inspection
 * row — Google's verdict word, or null with the reason.
 *
 * @param {{ send: (req: any) => Promise<any> }} transport
 * @param {string} siteUrl
 * @param {string} url
 * @param {CallOptions} [opts]
 */
export async function inspectUrl(transport, siteUrl, url, opts = {}) {
  if (!underProperty(siteUrl, url)) return { result: nullVerdict(url, 'outside-property'), calls: 0 };
  const r = await callWithRetry(
    (signal) => transport.send({ method: 'POST', url: INSPECT_URL, data: { inspectionUrl: url, siteUrl }, signal }),
    opts,
  );
  if (!r.ok) return { result: nullVerdict(url, r.reason), calls: r.calls };
  const idx = r.body?.inspectionResult?.indexStatusResult ?? {};
  const verdict = VERDICTS.has(idx.verdict) ? idx.verdict : null;
  return {
    result: {
      url,
      verdict,
      coverageState: text(idx.coverageState, 256),
      googleCanonical: httpUrl(idx.googleCanonical),
      userCanonical: httpUrl(idx.userCanonical),
      reason: verdict ? null : idx.verdict === 'PARTIAL' ? 'verdict-partial' : 'verdict-unspecified',
    },
    calls: r.calls,
  };
}

const p75 = (metric) => {
  const v = Number(metric?.percentiles?.p75);
  return metric?.percentiles?.p75 == null || !Number.isFinite(v) || v < 0 ? null : v;
};

/**
 * CrUX field data at p75 for `{ origin }` or `{ url }`, all form factors.
 * `{ value, calls }`; `value` is the spider's CrUX shape. The key rides the
 * query string, as Google asks, and never reaches an error or a log line.
 *
 * @param {(url: string, init?: any) => Promise<any>} fetchFn
 * @param {string} key
 * @param {{ origin: string } | { url: string }} target
 * @param {CallOptions} [opts]
 */
export async function cruxRecord(fetchFn, key, target, opts = {}) {
  const r = await callWithRetry(async (signal) => {
    const res = await fetchFn(`${CRUX_URL}?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...target, metrics: CRUX_METRICS }),
    });
    if (!res.ok) throw new Error(`CrUX responded ${res.status}`);
    return res.json();
  }, opts);
  const none = (reason) => ({ lcpP75Ms: null, inpP75Ms: null, clsP75: null, reason });
  // 404 is CrUX's documented "chrome ux report data not found": too little
  // real-user traffic to publish, which is a fact, not a failure.
  if (!r.ok) return { value: none(r.status === 404 ? 'no-field-data' : r.reason), calls: r.calls };
  const m = r.body?.record?.metrics ?? {};
  const value = {
    lcpP75Ms: p75(m.largest_contentful_paint),
    inpP75Ms: p75(m.interaction_to_next_paint),
    clsP75: p75(m.cumulative_layout_shift),
    reason: null,
  };
  if (value.lcpP75Ms === null && value.inpP75Ms === null && value.clsP75 === null) {
    return { value: none('no-field-data'), calls: r.calls };
  }
  return { value, calls: r.calls };
}
