// CVL-461 S19 — A CAPPED CRAWL RE-READS LAST TIME'S PROBLEM PAGES AND COVERS EVERY LAYOUT. 73.8% of a scan's own-site
// [removed when published: a note that named a real site or a private business detail]
// With seo_recheck_first on, the room's crawl names the site's last full crawl (`priority: { fromRun }`), and the
// crawler (SPIDER_LAYOUT_FIRST, src/data/priority-from-run.ts) builds the pages it opens first from that run's own
// stored layouts and findings: one page per layout, a second of each layout with a defect of its own, then the pages
// that carried a page-level finding, at most half the budget (owner D23). Off (the default), nothing is sent.
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs';

export const RECHECK_FIRST_FLAG = 'seo_recheck_first';

const LAST_FULL_SQL = `select task_id from seo_audit_runs
  where workspace_id = $1 and provider = 'spider' and ${FULL_CRAWL_SQL} order by started_at desc limit 1`;

/** The flag on the runtime_flags row, for a caller with no flag reader of its own (the flow cron); missing reads off. */
export async function flagRow(pool, name) {
  try { return (await pool.query('select enabled from runtime_flags where name = $1', [name])).rows[0]?.enabled === true; } catch { return false; }
}

/** The spider run id of the site's last full crawl, or null while the flag is off or none came before. */
export async function priorityRun(ctx, pool, ws) {
  const on = ctx.isFlagOn ? await ctx.isFlagOn(pool, RECHECK_FIRST_FLAG) : await flagRow(pool, RECHECK_FIRST_FLAG);
  if (!on) return null;
  return (await pool.query(LAST_FULL_SQL, [ws])).rows[0]?.task_id ?? null;
}
