// CVL-602 (owner 2026-10-30: the free result shows ALL its findings, rendered on the server): THE FINISHED FREE SCAN'S
// native-1, read server-side from the crawler's status, the same read the claim makes when a visitor signs up, so the
// free result and the account show one report.
//
// PUBLIC, SO BOUNDED. Only an id of the shape the page opens is asked about (FREE_SCAN_ID, seo-audit.js reopen()); the
// tenant is the public scan tenant, fixed here and never taken from a request, so no customer's run can be read; the
// read has a hard timeout (the page route's is short enough to fall back to the static page inside its paint budget)
// and a size cap (a status carries the analysis blob: 3.8 MB on a 450-page run; a free run is small, and anything
// over the cap is dropped, never half-read); only a finished run is a result. Nothing the crawler sends is passed on
// except what crawlJobSummary keeps, taken by name: native-1 as an account stores it, with no link graph (CVL-616
// round 2). Never throws.
import { PUBLIC_SCAN_TENANT, spiderBase, spiderToken } from './seo-spider-client.mjs';
import { crawlJobSummary } from './seo-native-summary.mjs';

/** The ids /seo-audit reopens (seo-audit.js): the crawler's uuids, and the 8 to 80 characters links in the wild carry. */
export const FREE_SCAN_ID = /^[A-Za-z0-9-]{8,80}$/;
/** The JSON route's wait (/api/scan/report) and the page route's (the server-rendered result: a fallback to the
 *  static page must stay inside the "result shown ≤ today" budget). */
export const REPORT_TIMEOUT_MS = 8000;
export const PAGE_TIMEOUT_MS = 4000;
/** Bytes of the crawler's status read at most; over it, the read is dropped. */
export const STATUS_MAX_BYTES = 2_000_000;

/** The body as text, or null past `maxBytes` (the read is cancelled there, never finished). */
async function readCapped(res, maxBytes) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!res.body?.getReader) {
    const text = await res.text();
    return Buffer.byteLength(text) > maxBytes ? null : text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

/**
 * { ok: true, report: { native1, target, scannedAt } } for a finished run, else { ok: false, status, reason }:
 * 400 an id of another shape (nothing is asked), 503 no crawler configured, 404 a run the public tenant does not have
 * (never issued, another tenant's, or dropped by the crawler as old), 409 not finished, 502 the crawler failing, too
 * slow, too large or unreadable.
 * @param {Record<string, string | undefined>} env
 * @param {string} scanId
 * @param {{ timeoutMs: number, maxBytes?: number, fetchImpl?: typeof fetch }} opts
 */
export async function readFinishedScan(env, scanId, { timeoutMs, maxBytes = STATUS_MAX_BYTES, fetchImpl = fetch }) {
  if (typeof scanId !== 'string' || !FREE_SCAN_ID.test(scanId)) return { ok: false, status: 400, reason: 'bad_id' };
  const base = spiderBase(env);
  const token = spiderToken(env);
  if (!base || !token) return { ok: false, status: 503, reason: 'no_crawler' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/api/crawl/status?runId=${encodeURIComponent(scanId)}&limit=1`, {
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': PUBLIC_SCAN_TENANT },
      signal: controller.signal,
    });
    if (res.status === 404) return { ok: false, status: 404, reason: 'not_found' };
    if (!res.ok) return { ok: false, status: 502, reason: 'crawler' };
    const text = await readCapped(res, maxBytes);
    if (text === null) return { ok: false, status: 502, reason: 'too_large' };
    let status;
    try { status = JSON.parse(text); } catch { return { ok: false, status: 502, reason: 'unreadable' }; }
    if (status?.run?.status !== 'done') return { ok: false, status: 409, reason: 'not_finished' };
    return {
      ok: true,
      report: {
        native1: crawlJobSummary(status),
        target: typeof status.run.startUrl === 'string' ? status.run.startUrl : null,
        scannedAt: typeof status.run.finishedAt === 'string' ? status.run.finishedAt : null,
      },
    };
  } catch {
    return { ok: false, status: 502, reason: controller.signal.aborted ? 'timeout' : 'crawler' };
  } finally {
    clearTimeout(timer);
  }
}
