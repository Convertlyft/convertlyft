import { fileURLToPath } from 'node:url';
import { AdminStoreUnavailable, adminPool } from './admin-store.mjs';
import { cronRunRows, jobRunRows } from './admin-alerts-store.mjs';

/**
 * The Health tab's reads (CVL-372 S2), as cvl_admin. Read only. Every number the tab shows comes
 * from one of these, through packages/db/src/ops-health.ts, which judges them.
 */

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}

const iso = (v) => (v ? new Date(v).toISOString() : null);

/** Newest runs per registered job: job_runs (newest two) and pg_cron (newest two per job name). */
export async function jobRuns(markerJobs) {
  const [runs, cron] = await Promise.all([jobRunRows(markerJobs), cronRunRows()]);
  const out = {};
  for (const r of runs) {
    if (!r.ran_at) continue;
    (out[r.job] ??= []).push({ ranAt: iso(r.ran_at), outcome: r.outcome, counts: r.counts ?? null, detail: r.detail ?? null });
  }
  for (const r of cron) {
    const list = (out[r.jobname] ??= []);
    if (list.length < 2) list.push({ ranAt: iso(r.start_time), outcome: r.status === 'succeeded' ? 'ok' : 'failed' });
  }
  return out;
}

/** CVL-633: the last day's run starts per job, each marked finished or not (ops-health.ts JOB_STARTS_SQL, 0569). */
export async function jobStarts(sql, markerJobs) {
  if (!sql) return {};
  const { rows } = await pool().query(sql, [markerJobs]);
  const out = {};
  for (const r of rows) (out[r.job] ??= []).push({ startedAt: iso(r.started_at), finished: r.finished === true });
  return out;
}

/** Vendor answers in the last hour and the newest event received (0359, sums and times only). */
export async function signals(now) {
  const { rows } = await pool().query(
    'select kind, subject, calls, failed, auth_failed, last_at from admin_private.health_signals($1)',
    [new Date(now.getTime() - 3600000)],
  );
  const vendors = {};
  let ingestLastAt = null;
  for (const r of rows) {
    if (r.kind === 'vendor') {
      vendors[r.subject] = { calls: Number(r.calls), failed: Number(r.failed), authFailed: Number(r.auth_failed), lastAt: iso(r.last_at) };
    } else if (r.kind === 'ingest') {
      ingestLastAt = iso(r.last_at);
    }
  }
  return { vendors, ingestLastAt };
}

/** Distinct errors (fingerprints) seen in the last hour, per reporting service. */
export async function recentErrors(now) {
  const { rows } = await pool().query(
    'select service, count(*)::int as fingerprints from platform_errors where last_seen > $1 group by service',
    [new Date(now.getTime() - 3600000)],
  );
  return Object.fromEntries(rows.map((r) => [r.service, { fingerprints: r.fingerprints }]));
}

/** email_log in the last 24 hours, per status. */
export async function emailStatuses(now) {
  const { rows } = await pool().query(
    'select status, count(*)::int as n from email_log where sent_at > $1 group by status',
    [new Date(now.getTime() - 86400000)],
  );
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

/**
 * GET each registry URL once, 5 s each, in parallel. The URLs come from the registry constant only
 * (a test holds them to convertlyft.example), never from the request.
 */
export async function probe(urls, fetchImpl = fetch) {
  const out = {};
  await Promise.all(urls.map(async (url) => {
    const t = Date.now();
    try {
      const res = await fetchImpl(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(5000) });
      out[url] = { status: res.status, ms: Date.now() - t };
    } catch {
      out[url] = { status: null, ms: null };
    }
  }));
  return out;
}

/** Public API and MCP calls in the last 24 hours, per operation (api_audit, cvl_admin's column grant). */
export async function auditOps(now) {
  const { rows } = await pool().query(
    `select surface, operation, count(*)::int as calls,
            (count(*) filter (where status between 400 and 499))::int as s4xx,
            (count(*) filter (where status >= 500))::int as s5xx,
            percentile_disc(0.95) within group (order by duration_ms)::int as p95_ms
       from api_audit where at > $1 group by surface, operation`,
    [new Date(now.getTime() - 86400000)],
  );
  return rows;
}

/** The deploy's route list (written by build-staging); in the repo, the tree itself. */
export async function apiRoutes() {
  try {
    return (await import('../../vendor/db/api-routes.json', { with: { type: 'json' } })).default;
  } catch {
    const { listApiRoutes } = await import('../../../packages/db/src/api-routes.mjs');
    return listApiRoutes(fileURLToPath(new URL('..', import.meta.url)));
  }
}
