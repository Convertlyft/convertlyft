import { adminRoute, readJsonBody } from '../_lib/admin-guard.mjs';
import {
  THRESHOLDS,
  cronRunRows,
  jobRunRows,
  moneyHookAvailable,
  openIncidentRows,
  recentFireRows,
  setThreshold,
  thresholdRows,
} from '../_lib/admin-alerts-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * Tab 12, Alerts (admin module A8; decisions doc §1.1, §8, Q11, R20, R21).
 *
 * GET  /api/admin/alerts — the rules and what triggers each, the owner's
 *      thresholds (blank = not set = no alert), open incidents, recent fires,
 *      the job registry with each job's last run and state, and whether the
 *      ops bot and the CVA hook (CVL-379) are connected (env only; the chat id
 *      and the hook's address and secret are never shown or editable).
 * POST /api/admin/alerts { key, value } — set a threshold (value > 0) or clear
 *      it (value null). Audited in admin_audit in the same transaction. No
 *      step-up: a threshold moves no money (decisions doc §1.2 guards).
 */

let opsModule = null;
/** The rules + registry bundle: vendored in a deploy, read from packages/db in the repo. */
async function loadOps() {
  if (!opsModule) {
    try {
      opsModule = await import('../../vendor/db/ops-alerts.mjs');
    } catch {
      opsModule = await import('../../../packages/db/src/ops-alerts.ts');
    }
  }
  return opsModule;
}

const iso = (v) => (v ? new Date(v).toISOString() : null);

/** Each registry job with its last runs and what the alerter's job rules say about it now. */
async function registryView(ops, now) {
  const rows = ops.registryRows();
  const markerJobs = rows.filter((r) => r.marker === 'job_runs').map((r) => r.job);
  const [runs, cron] = await Promise.all([jobRunRows(markerJobs), cronRunRows()]);
  const byJob = new Map();
  const lastOk = new Map();
  for (const r of runs) {
    if (r.last_ok) lastOk.set(r.job, iso(r.last_ok));
    if (!r.ran_at) continue;
    const list = byJob.get(r.job) ?? [];
    list.push({ ranAt: iso(r.ran_at), outcome: r.outcome, counts: r.counts, detail: r.detail });
    byJob.set(r.job, list);
  }
  for (const r of cron) {
    const list = byJob.get(r.jobname) ?? [];
    const run = { ranAt: iso(r.start_time), outcome: r.status === 'succeeded' ? 'ok' : 'failed' };
    if (run.outcome === 'ok' && !lastOk.has(r.jobname)) lastOk.set(r.jobname, run.ranAt);
    if (list.length < 2) list.push(run);
    byJob.set(r.jobname, list);
  }
  const jobs = rows.map((entry) => {
    const key = entry.marker === 'pg_cron' ? entry.service : entry.job;
    return { entry, runs: byJob.get(key) ?? [], lastOkAt: lastOk.get(key) ?? null };
  });
  const findings = ops.evaluateConditions({
    now, jobs, building: [], keyFailures: [], spend: { todayUsd: 0, thresholdUsd: null }, eventsInQuietWindow: null,
  });
  const rulesOf = (job) => findings.filter((f) => f.detail.job === job).map((f) => f.rule);
  return jobs.map(({ entry, runs: r, lastOkAt }) => {
    const rules = rulesOf(entry.job);
    return {
      job: entry.job, host: entry.host, service: entry.service, cadence: entry.cadence, marker: entry.marker,
      windowMinutes: entry.windowMinutes, escalateMinutes: entry.escalateMinutes, backstopHours: entry.backstopHours,
      lastRunAt: r[0]?.ranAt ?? null, lastOutcome: r[0]?.outcome ?? null, lastOkAt,
      state: r.length === 0 ? 'never_ran' : rules.includes('job_missed') ? 'missed' : rules.includes('job_failing') ? 'failing' : rules.includes('job_stale') ? 'stale' : 'ok',
    };
  });
}

async function view(ops) {
  const now = new Date();
  const [registry, incidents, fires, settings, moneyHook] = await Promise.all([
    registryView(ops, now), openIncidentRows(), recentFireRows(), thresholdRows(), moneyHookAvailable(),
  ]);
  const set = new Map(settings.map((s) => [s.key, s]));
  return {
    at: now.toISOString(),
    opsBot: { connected: ops.opsBotConnected(process.env) },
    // CVL-379: whether pages also become CVA tasks. Env only, like the bot; values never shown.
    cvaHook: { connected: ops.alertHookConnected(process.env) },
    rules: ops.RULES,
    thresholds: THRESHOLDS.map((t) => ({
      ...t, value: set.get(t.key)?.value ?? null, setAt: iso(set.get(t.key)?.set_at),
    })),
    counts: ops.registryCounts(),
    registry,
    incidents: incidents.map((i) => ({ ...i, id: Number(i.id), opened_at: iso(i.opened_at), notified_at: iso(i.notified_at), escalated_at: iso(i.escalated_at), last_seen_at: iso(i.last_seen_at) })),
    fires: fires.map((f) => ({ ...f, id: Number(f.id), at: iso(f.at) })),
    hooks: { refundDispute: moneyHook ? 'live' : 'waiting_for_a5' },
  };
}

/** A threshold value: a positive dollar amount with at most 2 decimals, or null to clear. */
export function parseThreshold(raw) {
  if (raw === null || raw === '') return { ok: true, value: null };
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+(\.\d{1,2})?$/.test(raw.trim()) ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n >= 1e10 || Math.round(n * 100) !== n * 100) return { ok: false };
  return { ok: true, value: n.toFixed(2) };
}

export default adminRoute(async (req, res, { session, ip }) => {
  const ops = await loadOps();
  if (req.method === 'POST') {
    const body = await readJsonBody(req);
    const key = body?.key;
    if (!THRESHOLDS.some((t) => t.key === key)) return json(res, 400, { error: 'unknown_threshold' });
    const parsed = parseThreshold(body?.value ?? null);
    if (!parsed.ok) return json(res, 400, { error: 'bad_value' });
    await setThreshold({ key, value: parsed.value, session, ip, userAgent: req.headers?.['user-agent'] ?? null });
  }
  return json(res, 200, await view(ops));
}, { methods: ['GET', 'POST'] });
