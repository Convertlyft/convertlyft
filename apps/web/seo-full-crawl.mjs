// CVL-388 S3 (Appendix A/D): THE FULL CRAWL. Every audit reader shows the newest crawl that is done,
// of the site (not a list re-check) and carried at least one page (Appendix A: done, source <> list, rows > 0).
// A claimed free scan counts: it is a crawl of the site, and the first a new owner has. A 2-page
// re-check, a 0-page run, a crawl still running or one that failed never replaces it.

/** The SQL test, over seo_audit_runs' own columns (no alias). */
import { trueRun } from './seo-audit-noise.mjs';
export const FULL_CRAWL_SQL =
  `status = 'done' and coalesce(source, 'app') <> 'list' and coalesce((summary ->> 'documents')::int, 0) > 0`;

/** CVL-500 B: Site audit's two runs (seo-sql.mjs SEO_AUDIT_SQL `latest` and `full`), the FROM of each, so every read of
 *  them picks the same rows: the newest run, and the newest FULL crawl only when a newer run follows it. */
export const LATEST_RUN_FROM = `from seo_audit_runs where workspace_id = $1 order by started_at desc limit 1`;
export const FULL_SHOWN_FROM = `from seo_audit_runs r where workspace_id = $1 and ${FULL_CRAWL_SQL} and exists (select 1 from seo_audit_runs n where n.workspace_id = $1 and n.started_at > r.started_at)
      and not exists (select 1 from seo_audit_runs n where n.workspace_id = $1 and n.started_at > r.started_at and ${FULL_CRAWL_SQL}) order by started_at desc limit 1`;

/** The same test over a run as the reads send it ({ status, source, summary }). */
export function isFullCrawl(run) {
  if (!run || run.status !== 'done') return false;
  if (run.source === 'list') return false;
  return Number(run.summary?.documents ?? 0) > 0;
}

/**
 * CVL-388 S3: a re-check clears what it no longer finds. A list re-check that finished after the full
 * crawl read some of its pages again; a page-level issue it no longer flags on a page it read leaves
 * that issue (and the issue goes when no page is left). Site-wide issues stay: a list re-check reads
 * pages, not the site. `summary.cleared` says what went, and when. Anything else returns `full` as is.
 */
export function withRecheck(full, recheck) {
  const read = recheck?.summary?.run?.config?.listUrls;
  if (!full?.summary || recheck?.source !== 'list' || recheck.status !== 'done' || !Array.isArray(read) || read.length === 0) return full;
  const reread = new Set(read);
  const stillFlagged = new Map((recheck.summary.issues ?? []).map((i) => [String(i.issueId ?? i.id), new Set(i.samples ?? [])]));
  const cleared = [];
  const issues = [];
  for (const issue of full.summary.issues ?? []) {
    const id = String(issue.issueId ?? issue.id ?? '');
    if (issue.scope === 'site' || !Array.isArray(issue.samples)) { issues.push(issue); continue; }
    const gone = issue.samples.filter((p) => reread.has(p) && !stillFlagged.get(id)?.has(p));
    if (gone.length === 0) { issues.push(issue); continue; }
    cleared.push({ issueId: id, pages: gone, at: recheck.finishedAt ?? null });
    const samples = issue.samples.filter((p) => !gone.includes(p));
    const pageCount = Math.max(0, Number(issue.pageCount ?? issue.samples.length) - gone.length);
    if (pageCount === 0) continue;
    const evidence = issue.evidence && typeof issue.evidence === 'object'
      ? Object.fromEntries(Object.entries(issue.evidence).filter(([p]) => !gone.includes(p))) : issue.evidence;
    issues.push({ ...issue, samples, pageCount, ...(evidence === undefined ? {} : { evidence }) });
  }
  return cleared.length ? { ...full, summary: { ...full.summary, issues, cleared } } : full;
}

/** CVL-388 S3 (pp972): the one truth every surface lists and counts — the crawl's issues without the
 *  noise and the bot walls, less what a later list re-check no longer finds. */
export function auditTruth(full, recheck = null) {
  return trueRun(withRecheck(full, recheck));
}

/** CVL-388 (#1465 review): the newest list re-check by its own row — read even when a newer full crawl is the latest
 *  run, so the drawer settles it from what it found. Only what the drawer reads: pages read, reason, findings by page. */
export const RECHECK_RUN_SQL = `(select json_build_object('taskId', task_id, 'status', status, 'source', source, 'startedAt', started_at, 'finishedAt', finished_at,
    'summary', json_build_object('reason', summary ->> 'reason', 'run', json_build_object('error', summary #>> '{run,error}', 'config', json_build_object('listUrls', summary #> '{run,config,listUrls}')),
      'issues', (select coalesce(json_agg(json_build_object('issueId', coalesce(i ->> 'issueId', i ->> 'id'), 'samples', i -> 'samples')), '[]'::json)
        from jsonb_array_elements(case when jsonb_typeof(summary -> 'issues') = 'array' then summary -> 'issues' else '[]'::jsonb end) i)))
  from seo_audit_runs where workspace_id = $1 and source = 'list' order by started_at desc limit 1)`;
