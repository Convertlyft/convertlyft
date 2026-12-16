/**
 * CVL-444 S2 (seo_digest_audit_truth): the weekly digest reads the crawl Site audit shows.
 *
 * SEO_INSIGHT_SQL picks the newest done crawl that is not a list crawl, with no "read more than 0 pages"
 * test, and hands its issues on unfiltered. Site audit shows the newest FULL crawl (seo-full-crawl.mjs
 * FULL_CRAWL_SQL: done, not a list re-check, more than 0 documents) through `auditTruth`: the noise off and
 * what a later list re-check no longer finds cleared. This is the same read with that crawl, its finish time
 * (the date Site audit names) and the re-check Site audit applies (the newest run, when it is a done list
 * run). The rest of the blob is SEO_INSIGHT_SQL's own, unchanged.
 */
import { SEO_INSIGHT_SQL } from '../../apps/web/seo-sql.mjs';
import { FULL_CRAWL_SQL } from '../../apps/web/seo-full-crawl.mjs';

const NEWEST_DONE = `'taskId', task_id)
    from seo_audit_runs
     where workspace_id = $1 and status = 'done'
       -- S26: the site's crawl, never a list crawl of a few of its pages.
       and source <> 'list'
    order by started_at desc limit 1),`;

const NEWEST_FULL = `'taskId', task_id, 'finishedAt', finished_at)
    from seo_audit_runs
     where workspace_id = $1 and ${FULL_CRAWL_SQL}
    order by started_at desc limit 1),
  -- The re-check Site audit applies (run-shown.js): the newest run of all, when it is a done list run.
  'recheck', (
    select json_build_object('source', source, 'status', status, 'summary', summary, 'startedAt', started_at, 'finishedAt', finished_at)
      from (select source, status, summary, started_at, finished_at from seo_audit_runs
             where workspace_id = $1 order by started_at desc limit 1) n
     where n.source = 'list' and n.status = 'done'),`;

if (!SEO_INSIGHT_SQL.includes(NEWEST_DONE)) {
  throw new Error('crawl-truth-sql: SEO_INSIGHT_SQL no longer carries the crawl read this replaces');
}

export const SEO_INSIGHT_TRUTH_SQL: string = SEO_INSIGHT_SQL.replace(NEWEST_DONE, NEWEST_FULL);
