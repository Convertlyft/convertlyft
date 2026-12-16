// CVL-398 (0459): "Not a problem" for one page. The room's issue-on-purpose action, MCP's
// cvl_seo_issue_not_a_problem and REST pass `page`; the issue's other pages still count
// (seo-audit-issue-types.mjs countIssue reads the marks). The whole-site mark stays 0333's.

import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs';

/** One page's full address, as the crawl lists it (http or https, at most 2,048 characters), or null. */
export function pageOf(v) {
  const s = String(v ?? '').trim();
  if (!s || s.length > 2048) return null;
  try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:' ? s : null; } catch { return null; }
}

/** Why a page mark is refused, by pageListed's answer (false: not that issue's page; null: marks cannot count here). */
export const NOT_LISTED = {
  false: 'That page is not one of this issue’s pages on the latest crawl, so nothing was marked. Use the address exactly as the issue lists it.',
  null: 'Page by page marks need the latest crawl’s pages sorted by type, which this site does not have yet, so nothing was marked. Mark the issue for the whole site instead.',
};

/**
 * Mark (or, `off`, unmark) `issueId` not a problem on `page`. `q(sql, params)` runs a statement; `listed(url)`
 * answers pageListed (seo-audit-issue-types.mjs). Undo is never refused.
 */
export async function markPage(q, ws, issueId, page, off, listed) {
  const url = pageOf(page);
  if (!url) return { _status: 400, error: 'bad_request', reason: 'page is the full address of one page (http or https), as the issue lists it' };
  const ok = off ? true : await listed(url);
  if (ok !== true) return { _status: 409, error: ok === false ? 'page_not_listed' : 'page_marks_unavailable', reason: NOT_LISTED[String(ok)] };
  await (off
    ? q('delete from seo_issue_not_a_problem_pages where workspace_id = $1 and issue_id = $2 and page_url = $3', [ws, issueId, url])
    : q(`insert into seo_issue_not_a_problem_pages (workspace_id, issue_id, page_url) values ($1, $2, $3)
         on conflict (workspace_id, issue_id, page_url) do nothing`, [ws, issueId, url]));
  return { ok: true, issueId, page: url, onPurpose: !off };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * CVL-461 S25b (0552): the crawl stamps "This is wrong" keeps, read from seo_audit_runs and never from the request:
 * the run the room shows (this site's only), else the newest full crawl. `verified`: whether that crawl's build proved
 * the issue type (null when the crawl stored no build verdict). No crawl: every stamp null.
 */
export async function wrongReport(q, ws, issueId, runId) {
  const byId = UUID_RE.test(String(runId ?? ''));
  const [r] = await q(`select id::text as id, task_id, summary -> 'crawler' as crawler from seo_audit_runs
    where workspace_id = $1 and ${byId ? 'id = $2' : FULL_CRAWL_SQL} order by started_at desc limit 1`, byId ? [ws, runId] : [ws]);
  const c = r?.crawler && typeof r.crawler === 'object' ? r.crawler : null;
  return {
    run: r?.id ?? null, task: r?.task_id ?? null, build: typeof c?.build === 'string' ? c.build : null,
    verified: Array.isArray(c?.verifiedTypes) ? c.verifiedTypes.includes(issueId) : null,
  };
}

/** The whole-site mark (0333), `off` is Undo; `wrong` (This is wrong) adds its report, and a plain press never clears one. */
export async function markIssue(q, ws, issueId, off, wrong, runId) {
  if (off) {
    await q('delete from seo_issue_on_purpose where workspace_id = $1 and issue_id = $2', [ws, issueId]);
  } else {
    const report = wrong ? JSON.stringify(await wrongReport(q, ws, issueId, runId)) : null;
    await q(`insert into seo_issue_on_purpose (workspace_id, issue_id, wrong_report) values ($1, $2, $3::jsonb)
             on conflict (workspace_id, issue_id) do update set wrong_report = coalesce(excluded.wrong_report, seo_issue_on_purpose.wrong_report)`,
    [ws, issueId, report]);
  }
  return { ok: true, issueId, onPurpose: !off };
}
