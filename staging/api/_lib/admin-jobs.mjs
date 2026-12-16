import { adminPool, AdminStoreUnavailable, audit } from './admin-store.mjs';

/**
 * Admin module A7 — tab 8, Jobs & crawls (decisions §1.1 tab 8, §1.2 "Re-run
 * failed job/crawl", §6.3 "Admin re-runs refunded as a linked promo row").
 *
 * READS: job_runs (the scheduled jobs' markers), operator_runs (paid runs per
 * site and day) and seo_audit_runs (crawls), newest first. The job registry
 * (A8, migration 0260) is not on master yet; the tab reads it when it lands.
 *
 * RE-RUN: a failed spider crawl only. It goes through THE existing start path,
 * packages/db `startSiteCrawl` (vendored to staging/vendor/db/spider-crawl.mjs),
 * with every gate that path has — one crawl at a time, the spend gate, a saved
 * login. The new seo_audit_runs row and its admin_reruns link are written in
 * one transaction, so the poll that finishes the crawl
 * (apps/web/seo-audit-poll.mjs, unchanged) can never see the row without the
 * link. When it does finish, 0259's trigger posts the linked 'promo' row
 * ("Re-run by Convertlyft") equal to the crawl-pages charge it just made.
 *
 * NOT RE-RUNNABLE FROM HERE, and the tab says so: operator_runs are claimed by
 * the Railway rank job (scripts/rank-cron.ts), which takes a failed run back
 * itself on its day and re-runs a past day only from its CLI; job_runs are
 * markers of jobs that run on Railway, Vercel cron and pg_cron. Neither has a
 * start path the admin API can call.
 */

let runtimeOverride = null;
let lib = null;

/** Test seam: inject { startSiteCrawl } (packages/db/src/spider-crawl.ts); null restores. */
export function setSpiderCrawlForTesting(injected) {
  runtimeOverride = injected;
}

async function spiderCrawl() {
  if (runtimeOverride) return runtimeOverride;
  if (!lib) lib = await import('../../vendor/db/spider-crawl.mjs');
  return lib;
}

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}

const LIMIT = 100;

export async function listJobs() {
  const p = pool();
  const [jobs, runs, crawls] = await Promise.all([
    p.query(`select id, job, ran_at, outcome, counts, detail from job_runs order by ran_at desc limit $1`, [LIMIT]),
    p.query(
      `select r.id, r.workspace_id, w.name as workspace, r.run_type, r.run_date, r.status, r.attempt, r.cost_usd,
              r.error, r.claimed_at, r.finished_at, r.created_at
         from operator_runs r left join workspaces w on w.id = r.workspace_id
        order by r.created_at desc limit $1`, [LIMIT]),
    p.query(
      `select c.id, c.workspace_id, w.name as workspace, c.status, c.provider, c.source, c.cost_usd, c.started_at, c.finished_at,
              x.id as rerun_of_link, x.refunded_credits, x.refunded_at,
              exists (select 1 from admin_reruns y where y.source_id = c.id) as rerun_started
         from seo_audit_runs c left join workspaces w on w.id = c.workspace_id
         left join admin_reruns x on x.rerun_id = c.id
        order by c.started_at desc limit $1`, [LIMIT]),
  ]);
  return { jobRuns: jobs.rows, operatorRuns: runs.rows, crawls: crawls.rows, registry: null };
}

/** The PgDriver shape packages/db writes against, over a client in a transaction. */
function driverOver(client) {
  return {
    query: async (sql, params = []) => (await client.query(sql, params)).rows,
    exec: async (sql, params = []) => {
      await client.query(sql, params);
    },
  };
}

/**
 * Re-run one failed spider crawl, free to the customer. `client` is inside the
 * caller's transaction. Returns { ok, rerunId, runId } or { ok: false, status, error, reason? }.
 */
export async function rerunCrawl(client, { runId, reason }, ctx, meta = {}) {
  const src = (await client.query(
    `select c.id, c.workspace_id, c.status, c.provider, w.billing_account_id
       from seo_audit_runs c join workspaces w on w.id = c.workspace_id where c.id = $1`, [runId])).rows[0];
  if (!src) return { ok: false, status: 404, error: 'unknown_run' };
  if (src.status !== 'failed' || src.provider !== 'spider') return { ok: false, status: 409, error: 'not_a_failed_crawl' };
  const done = (await client.query('select 1 from admin_reruns where source_id = $1', [runId])).rows[0];
  if (done) return { ok: false, status: 409, error: 'already_rerun' };

  const { startSiteCrawl } = await spiderCrawl();
  const started = await startSiteCrawl(driverOver(client), process.env, { workspaceId: src.workspace_id, origin: 'app' });
  if (!started.ok) {
    await audit({
      actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.jobs.rerun_crawl', targetType: 'seo_audit_run',
      targetId: runId, onBehalfOf: src.workspace_id, after: { refused: started.reason }, reason, outcome: 'refused',
      ip: ctx.ip, userAgent: meta.userAgent ?? null,
    }, client);
    return { ok: false, status: 409, error: 'start_refused', reason: started.reason };
  }
  const row = (await client.query(
    `select id from seo_audit_runs where workspace_id = $1 and task_id = $2 order by started_at desc limit 1`,
    [src.workspace_id, started.runId])).rows[0];
  const link = (await client.query(
    `insert into admin_reruns (kind, source_id, rerun_id, workspace_id, billing_account_id, actor_id, reason)
     values ('crawl', $1, $2, $3, $4, $5, $6) returning id`,
    [runId, row.id, src.workspace_id, src.billing_account_id, ctx.session.actorId, reason ?? null])).rows[0];
  await audit({
    actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.jobs.rerun_crawl', targetType: 'seo_audit_run',
    targetId: runId, onBehalfOf: src.workspace_id, after: { rerun: row.id, spiderRun: started.runId, maxPages: started.maxPages },
    reason, relatedId: link.id, ip: ctx.ip, userAgent: meta.userAgent ?? null,
  }, client);
  return { ok: true, rerunId: row.id, runId: started.runId };
}
