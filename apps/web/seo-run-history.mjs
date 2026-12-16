// CVL-461 S41 (seo_run_summaries, default off) — EACH PAST SCAN'S NUMBERS, WITH THEIR DENOMINATORS.
//
// GET /seo/audit/history?ws= — the site's finished scans, newest first, as the crawler keeps them past retention
// [removed when published: a note that named a real site or a private business detail]
// common problems as "12 of 340 pages" — the pages a problem was on, of the pages its checks answered on. A problem no
// page check answers (a crawl-wide one) has no denominator, and says only its pages. Nothing here is computed between
// two scans. Owners' scans only: research samples are never shown.

import { spiderCall } from './seo-spider-client.mjs';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

export const RUN_HISTORY_FLAG = 'seo_run_summaries';

/** Erasure (scripts/gdpr.ts): every kept summary of the workspace on the crawler, its runs gone or not. */
export async function spiderEraseSummaries(env, { ws }) {
  return spiderCall(env, '/api/crawl/summaries', { method: 'DELETE', ws, timeoutMs: 60_000, answered: true });
}
export const HISTORY_SCANS = 20;
export const HISTORY_TOP_ISSUES = 5;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The crawler's summaries -> the room's rows: owners' finished scans, each with its top problems by pages. */
export function historyView(summaries, top = HISTORY_TOP_ISSUES) {
  return (Array.isArray(summaries) ? summaries : [])
    .filter((s) => s && s.population === 'customer')
    .map((s) => ({
      runId: String(s.runId),
      startedAt: s.startedAt ?? null,
      finishedAt: s.finishedAt ?? null,
      status: String(s.status ?? ''),
      documents: num(s.documents),
      issues: (Array.isArray(s.issues) ? s.issues : [])
        .filter((i) => num(i?.pagesAffected) !== null && i.pagesAffected > 0)
        .sort((a, b) => b.pagesAffected - a.pagesAffected || String(a.issueId).localeCompare(String(b.issueId)))
        .slice(0, top)
        .map((i) => ({ issueId: String(i.issueId), pagesAffected: i.pagesAffected, pagesChecked: num(i.pagesChecked) })),
    }));
}

/** @param {{ pool: any, env: Record<string, string | undefined>, isFlagOn?: (pool: unknown, name: string) => Promise<boolean> }} deps */
export function createRunHistoryRoute({ pool, env, isFlagOn = async (_pool, _name) => false }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };
  return async function handleRunHistory(res, ws) {
    if (!(await isFlagOn(pool, RUN_HISTORY_FLAG).catch(() => false))) return json(res, 404, { error: 'not_found' });
    const { rows } = await pool.query('select site_url from workspaces where id = $1', [ws]);
    const site = rows?.[0]?.site_url;
    if (!site) return json(res, 200, { scans: [] });
    try {
      const got = await spiderCall(env, `/api/crawl/summaries?site=${encodeURIComponent(site)}&limit=${HISTORY_SCANS}`, { ws, timeoutMs: 15_000 });
      return json(res, 200, { scans: historyView(got?.summaries) });
    } catch {
      return json(res, 502, { error: 'crawler_unavailable' });
    }
  };
}
