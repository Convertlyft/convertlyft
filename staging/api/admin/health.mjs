import { adminRoute } from '../_lib/admin-guard.mjs';
import { apiRoutes, auditOps, emailStatuses, jobRuns, jobStarts, probe, recentErrors, signals } from '../_lib/admin-health-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * Health tab (CVL-372 S2/S5): GET /api/admin/health. Read only.
 * Every entry of the service registry (packages/db/src/service-registry.mjs) with a status of pass,
 * warn, fail or unmeasured, what it is measured by, the detail behind the status, the failing
 * dependencies most likely to be the cause, and the first thing to do. Plus every registered job.
 */

let healthModule = null;
/** The judge + both registries: vendored in a deploy, read from packages/db in the repo. */
async function loadHealth() {
  if (!healthModule) {
    try {
      healthModule = await import('../../vendor/db/ops-health.mjs');
    } catch {
      healthModule = await import('../../../packages/db/src/ops-health.ts');
    }
  }
  return healthModule;
}

/** Everything the judge needs, read in parallel. `deps` lets the test replace the network. */
export async function readings(health, now, deps = {}) {
  const markerJobs = health.JOB_REGISTRY_JOBS ?? [];
  const urls = [...new Set(health.SERVICE_REGISTRY.filter((s) => s.live && s.health.signal.startsWith('http:'))
    .map((s) => s.health.signal.slice('http:'.length)))];
  const [runs, starts, sig, errors, email, http] = await Promise.all([
    jobRuns(markerJobs), jobStarts(health.JOB_STARTS_SQL, markerJobs), signals(now), recentErrors(now), emailStatuses(now), probe(urls, deps.fetch),
  ]);
  return { now, jobRuns: runs, jobStarts: starts, vendors: sig.vendors, ingestLastAt: sig.ingestLastAt, errors, email, http, dbOk: true };
}

export default adminRoute(async (_req, res) => {
  const health = await loadHealth();
  const r = await readings(health, new Date());
  const [routes, ops] = await Promise.all([apiRoutes(), auditOps(r.now)]);
  const t = r.jobRuns['route-timing']?.[0];
  const timing = t?.counts?.routes ? { at: t.ranAt, routes: t.counts.routes } : null;
  return json(res, 200, {
    ...health.computeHealth(r),
    // CVL-811: The Chat's row reads "switched off" while Ask is (packages/db/src/ask-switch.ts askEnabled, inline here).
    endpoints: health.endpointHealth(routes, timing, ops, { askOff: process.env.CVL_ASK_ENABLED !== '1' }),
    window: 'jobs: each job’s own window · vendors, errors: last hour · email, API and MCP calls: last 24 hours · routes: the route-timing job’s last 24 hours · ingest: last 2 hours',
    source: 'service-registry.mjs, job-registry.mjs, job_runs, job_run_starts (lost runs), cron.job_run_details, admin_private.health_signals (0359), platform_errors, email_log, api_audit, route-timing (Vercel request logs), live GETs',
  });
});
