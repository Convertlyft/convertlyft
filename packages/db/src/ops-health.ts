/**
 * OPS HEALTH (CVL-372 S2): one status per entry in the service registry, from readings the admin
 * endpoint has already taken. Pure: no database, no network, so every rule here is tested as is
 * (packages/db/tests/ops-health.test.ts) and the endpoint only gathers.
 *
 * pass = working · warn = working with something to look at · fail = broken · unmeasured = we have no
 * signal for it (shown as such, never as healthy). Every `detail` line is built from the readings it
 * was given; nothing here invents a figure.
 */
import { FAILED_RUNS_IN_A_ROW, JOB_REGISTRY, ROLLUP_MAX_LAG_SECONDS, inMarkerGrace, windowOf } from './job-registry.mjs';
import type { RegistryEntry } from './job-registry.mjs';
import { SERVICE_REGISTRY } from './service-registry.mjs';
import type { ServiceEntry } from './service-registry.mjs';
import { ASK_CHAT_ROUTE, DEEP_HEALTH_ROUTE } from './route-timing';

export { SERVICE_REGISTRY };

/** The jobs whose runs are job_runs rows (the rest are read from pg_cron). */
export const JOB_REGISTRY_JOBS = JOB_REGISTRY.filter((e) => e.marker === 'job_runs').map((e) => e.job);

export type Status = 'pass' | 'warn' | 'fail' | 'unmeasured';

export interface JobRun {
  ranAt: string;
  outcome: string;
  counts?: Record<string, unknown> | null;
  detail?: string | null;
}

/** CVL-633: one run start (job_run_starts, 0569) and whether a job_runs row of its job landed before the next start. */
export interface JobStart {
  startedAt: string;
  finished: boolean;
}

/**
 * CVL-633: a start with no job_runs row of its job after it, older than this, is a LOST run (killed with its wrapper:
 * a redeploy, an out-of-memory kill). Neither the registry nor Railway holds a run timeout, so one documented default
 * for every job, chosen, not measured: a run with no job_runs row 6 hours after its start is lost. A job whose runs
 * can take longer gets its own value here before it ships.
 */
export const LOST_AFTER_MINUTES = 360;

/**
 * CVL-633: the last day's starts per job, newest first, each marked finished when a job_runs row of its job landed at
 * or after it (5 s of clock slack) and before the job's next start. Read by the Health tab's store; $1 the job names.
 */
export const JOB_STARTS_SQL = `select s.job, s.started_at,
       exists (select 1 from job_runs r
                where r.job = s.job and r.ran_at >= s.started_at - interval '5 seconds'
                  and r.ran_at < coalesce((select min(n.started_at) from job_run_starts n
                                            where n.job = s.job and n.started_at > s.started_at), 'infinity'::timestamptz)) as finished
  from job_run_starts s
 where s.job = any($1::text[]) and s.started_at > now() - interval '24 hours'
 order by s.job, s.started_at desc`;

export interface Readings {
  now: Date;
  /** Newest first, keyed by job name (pg_cron jobs by their service name). */
  jobRuns: Record<string, JobRun[]>;
  /** CVL-633: the last day's starts per job_runs job, newest first (absent: none read). */
  jobStarts?: Record<string, JobStart[]>;
  /** vendor_calls in the last hour, per vendor. */
  vendors: Record<string, { calls: number; failed: number; authFailed: number; lastAt: string | null }>;
  /** Newest event received in the last 2 hours; null = none. */
  ingestLastAt: string | null;
  /** Distinct platform_errors (fingerprints) seen in the last hour, per service. */
  errors: Record<string, { fingerprints: number }>;
  /** email_log in the last 24 hours, per status. */
  email: Record<string, number>;
  /** GET results per URL; status null = no answer. */
  http: Record<string, { status: number | null; ms: number | null }>;
  /** A query answered. */
  dbOk: boolean;
}

export interface JobHealth {
  job: string;
  host: string;
  state: 'ok' | 'last_failed' | 'failing' | 'missed' | 'never_ran' | 'waiting_first_run' | 'lost';
  status: Status;
  lastRunAt: string | null;
  detail: string | null;
}

export interface ServiceHealth {
  id: string;
  name: string;
  kind: ServiceEntry['kind'];
  where: string;
  live: boolean;
  dependsOn: readonly string[];
  check: string;
  signal: string;
  runbook: string;
  status: Status;
  detail: string;
  /** Dependencies that are failing: the likely cause when this one fails too. */
  blockedBy: string[];
}

const RANK: Record<Status, number> = { unmeasured: 0, pass: 1, warn: 2, fail: 3 };
export const worst = (list: Status[]): Status =>
  list.reduce<Status>((w, s) => (RANK[s] > RANK[w] ? s : w), list.length ? 'pass' : 'unmeasured');

const minutesSince = (iso: string | null, now: Date) => (iso ? (now.getTime() - Date.parse(iso)) / 60000 : null);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One registered job's state, by its own window and the alerter's "last 2 runs failed"; a job otherwise ok whose
 *  last day holds a lost run (CVL-633) reads 'lost'. */
export function jobHealth(entry: RegistryEntry, runs: JobRun[], now: Date, starts: JobStart[] = []): JobHealth {
  const health = runHealth(entry, runs, now);
  if (health.state !== 'ok') return health;
  const lost = starts.filter((s) => !s.finished && minutesSince(s.startedAt, now)! > LOST_AFTER_MINUTES);
  if (lost.length === 0) return health;
  return {
    ...health, state: 'lost', status: 'warn',
    detail: `${plural(lost.length, 'run')} in the last day started and never finished (newest started ${lost[0]!.startedAt}): killed with its wrapper, by a redeploy or an out-of-memory kill.`,
  };
}

function runHealth(entry: RegistryEntry, runs: JobRun[], now: Date): JobHealth {
  const window = windowOf(entry);
  const last = runs[0] ?? null;
  const base = { job: entry.job, host: entry.host, lastRunAt: last?.ranAt ?? null };
  if (!last) {
    if (inMarkerGrace(entry, window, now)) {
      return { ...base, state: 'waiting_first_run', status: 'pass', detail: 'New job, inside its first window.' };
    }
    return { ...base, state: 'never_ran', status: 'fail', detail: 'No run recorded.' };
  }
  const age = minutesSince(last.ranAt, now)!;
  if (window != null && age > window) {
    return { ...base, state: 'missed', status: 'fail', detail: `Last run ${Math.round(age)} min ago; its window is ${window} min.` };
  }
  const failedInARow = runs.slice(0, FAILED_RUNS_IN_A_ROW).filter((r) => r.outcome !== 'ok').length;
  if (failedInARow >= FAILED_RUNS_IN_A_ROW && runs.length >= FAILED_RUNS_IN_A_ROW) {
    return { ...base, state: 'failing', status: 'fail', detail: `Last ${FAILED_RUNS_IN_A_ROW} runs failed: ${last.detail ?? 'no detail recorded'}` };
  }
  if (last.outcome !== 'ok') {
    return { ...base, state: 'last_failed', status: 'warn', detail: `Last run failed: ${last.detail ?? 'no detail recorded'}` };
  }
  return { ...base, state: 'ok', status: 'pass', detail: null };
}

export function allJobs(r: Readings): JobHealth[] {
  return JOB_REGISTRY.map((e) => jobHealth(e, r.jobRuns[e.marker === 'pg_cron' ? e.service : e.job] ?? [], r.now,
    e.marker === 'job_runs' ? r.jobStarts?.[e.job] ?? [] : []));
}

/** What one signal reads, from the readings. */
export function signalHealth(signal: string, r: Readings, jobs: JobHealth[]): { status: Status; detail: string } {
  const [kind, ...rest] = signal.split(':');
  const arg = rest.join(':');
  switch (kind) {
    case 'http': {
      const h = r.http[arg];
      if (!h || h.status === null) return { status: 'fail', detail: `${arg} did not answer.` };
      const ok = h.status >= 200 && h.status < 300;
      return { status: ok ? 'pass' : 'fail', detail: `${arg} answered ${h.status}${h.ms != null ? ` in ${h.ms} ms` : ''}.` };
    }
    case 'jobs': {
      const mine = jobs.filter((j) => j.host === arg);
      const bad = mine.filter((j) => j.status !== 'pass');
      if (bad.length === 0) return { status: 'pass', detail: `All ${plural(mine.length, 'job')} on time.` };
      return {
        status: worst(bad.map((j) => j.status)),
        detail: `${bad.length} of ${plural(mine.length, 'job')} need a look: ${bad.map((j) => `${j.job} (${j.state.replace(/_/g, ' ')})`).join(', ')}.`,
      };
    }
    case 'job': {
      const j = jobs.find((x) => x.job === arg);
      if (!j) return { status: 'unmeasured', detail: `${arg} is not in the job registry.` };
      return { status: j.status, detail: j.detail ?? `${arg} on time.` };
    }
    case 'ingest': {
      const age = minutesSince(r.ingestLastAt, r.now);
      if (age === null) return { status: 'fail', detail: 'No event received in the last 2 hours.' };
      const status: Status = age <= 15 ? 'pass' : 'warn';
      return { status, detail: `Newest event received ${Math.max(0, Math.round(age))} min ago.` };
    }
    case 'rollup': {
      const j = jobs.find((x) => x.job === 'rollup');
      const lag = Number(r.jobRuns.rollup?.[0]?.counts?.lag_seconds);
      const lagLine = Number.isFinite(lag) ? `Lag ${lag} s (limit ${ROLLUP_MAX_LAG_SECONDS} s).` : 'Lag not recorded.';
      if (!j || j.status === 'fail') return { status: 'fail', detail: `${j?.detail ?? 'rollup not registered.'} ${lagLine}` };
      if (Number.isFinite(lag) && lag > ROLLUP_MAX_LAG_SECONDS) return { status: 'warn', detail: lagLine };
      return { status: j.status, detail: lagLine };
    }
    case 'vendor_calls': {
      const v = r.vendors[arg];
      if (!v || v.calls === 0) return { status: 'unmeasured', detail: 'No calls in the last hour, so nothing to judge.' };
      const line = `${plural(v.calls, 'call')} in the last hour, ${v.failed} not ok, ${v.authFailed} refused as unauthorised.`;
      if (v.authFailed > 0) return { status: 'fail', detail: line };
      return { status: v.failed > 0 ? 'warn' : 'pass', detail: line };
    }
    case 'email_log': {
      const total = Object.values(r.email).reduce((a, b) => a + b, 0);
      if (total === 0) return { status: 'unmeasured', detail: 'No email sent in the last 24 hours.' };
      const bad = ['failed', 'bounced', 'complained'].map((s) => [s, r.email[s] ?? 0] as const).filter(([, n]) => n > 0);
      const line = `${plural(total, 'email')} in 24 h${bad.length ? `: ${bad.map(([s, n]) => `${n} ${s}`).join(', ')}` : ', none failed'}.`;
      return { status: bad.length ? 'warn' : 'pass', detail: line };
    }
    case 'platform_errors': {
      const e = r.errors[arg];
      if (!e || e.fingerprints === 0) return { status: 'pass', detail: 'No errors reported in the last hour.' };
      return { status: 'warn', detail: `${plural(e.fingerprints, 'distinct error')} seen in the last hour.` };
    }
    case 'db':
      return r.dbOk ? { status: 'pass', detail: 'The database answered.' } : { status: 'fail', detail: 'The database did not answer.' };
    case 'none':
      return { status: 'unmeasured', detail: 'Not measured yet.' };
    default:
      return { status: 'unmeasured', detail: `Unknown signal ${signal}.` };
  }
}

/** Every registry entry with its status, the jobs behind them, and the overall line. */
export function computeHealth(r: Readings) {
  const jobs = allJobs(r);
  const first = SERVICE_REGISTRY.map((s) => {
    const h = s.live ? signalHealth(s.health.signal, r, jobs) : { status: 'unmeasured' as Status, detail: 'Not live yet.' };
    return { s, ...h };
  });
  const statusOf = new Map(first.map((x) => [x.s.id, x.status]));
  const services: ServiceHealth[] = first.map(({ s, status, detail }) => ({
    id: s.id, name: s.name, kind: s.kind, where: s.where, live: s.live, dependsOn: s.dependsOn,
    check: s.health.check, signal: s.health.signal, runbook: s.runbook, status, detail,
    blockedBy: s.dependsOn.filter((d) => statusOf.get(d) === 'fail'),
  }));
  const live = services.filter((s) => s.live);
  const count = (st: Status) => live.filter((s) => s.status === st).length;
  return {
    at: r.now.toISOString(),
    overall: worst(live.map((s) => s.status).filter((s) => s !== 'unmeasured')),
    counts: { pass: count('pass'), warn: count('warn'), fail: count('fail'), unmeasured: count('unmeasured') },
    services,
    jobs,
  };
}

// ── Endpoints (CVL-372 S3): every API function in the code, joined to what was measured. ──
//
// Sources, both already recorded on prod: the route-timing job's newest job_runs row (Vercel's own
// request logs, last 24 h: requests, p50/p95/max, 5xx per route) and api_audit (the public API and
// MCP, per operation). A route nobody called in the window is "unmeasured", never "working".

/** Lines the judge draws; named so the tab can say them. */
export const ENDPOINT_LINES = Object.freeze({ slowP95Ms: 3000, failShare5xx: 0.05 });

/** `admin/health.mjs` → `/api/admin/health`, the route name Vercel's logs use. */
export function routeFromFile(rel: string): string {
  return `/api/${rel.split('\\').join('/').replace(/\.mjs$/, '')}`;
}

export interface RouteTimingRow {
  route: string;
  requests: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
  errors_5xx: number;
}

export interface AuditOp {
  surface: string;
  operation: string;
  calls: number;
  s4xx: number;
  s5xx: number;
  p95_ms: number | null;
}

export interface EndpointHealth {
  route: string;
  requests: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  errors5xx: number | null;
  status: Status;
  detail: string;
}

function judgeTraffic(requests: number, errors5xx: number, p95: number | null): { status: Status; detail: string } {
  if (requests === 0) return { status: 'unmeasured', detail: 'No requests in the window.' };
  const share = errors5xx / requests;
  const parts = [`${plural(requests, 'request')}`, `${errors5xx} server errors`];
  if (p95 != null) parts.push(`p95 ${p95} ms`);
  const line = `${parts.join(', ')}.`;
  if (errors5xx > 0 && share >= ENDPOINT_LINES.failShare5xx) return { status: 'fail', detail: line };
  if (errors5xx > 0) return { status: 'warn', detail: line };
  if (p95 != null && p95 > ENDPOINT_LINES.slowP95Ms) return { status: 'warn', detail: `${line} Slower than ${ENDPOINT_LINES.slowP95Ms} ms at p95.` };
  return { status: 'pass', detail: line };
}

/** Every code route with its last-24-h figures, routes served but not in the code, and API/MCP ops. */
/** The connect route that serves The Chat's doors (route-timing keys those apart as ASK_CHAT_ROUTE). */
const CONNECT_ACTION_ROUTE = '/api/connect/[provider]/[action]';

/**
 * CVL-811 (CVA-152): The Chat's doors are their own row beside the connect route that serves them. While Ask is switched
 * off (`askOff`) that row passes and says so: its 503s are ask_off, the dashboard's probe, not a failure.
 */
export function endpointHealth(codeRoutes: readonly string[], timing: { at: string; routes: RouteTimingRow[] } | null, audit: AuditOp[], opts: { askOff?: boolean } = {}) {
  const listed = codeRoutes.includes(CONNECT_ACTION_ROUTE) && !codeRoutes.includes(ASK_CHAT_ROUTE) ? [...codeRoutes, ASK_CHAT_ROUTE] : [...codeRoutes];
  const byRoute = new Map((timing?.routes ?? []).map((r) => [r.route, r]));
  const routes: EndpointHealth[] = listed.sort().map((route) => {
    const t = byRoute.get(route);
    if (!timing) return { route, requests: null, p50Ms: null, p95Ms: null, errors5xx: null, status: 'unmeasured', detail: 'No route timing recorded yet.' };
    if (route === ASK_CHAT_ROUTE && opts.askOff) {
      return { route, requests: t?.requests ?? 0, p50Ms: t?.p50_ms ?? null, p95Ms: t?.p95_ms ?? null, errors5xx: t?.errors_5xx ?? 0, status: 'pass',
        detail: 'Switched off: Ask is off (CVL_ASK_ENABLED unset), so these doors answer 503 ask_off by design.' };
    }
    if (!t) return { route, requests: 0, p50Ms: null, p95Ms: null, errors5xx: 0, status: 'unmeasured', detail: 'No requests in the window.' };
    return { route, requests: t.requests, p50Ms: t.p50_ms, p95Ms: t.p95_ms, errors5xx: t.errors_5xx, ...judgeTraffic(t.requests, t.errors_5xx, t.p95_ms) };
  });
  const code = new Set(listed);
  const notInCode = (timing?.routes ?? []).filter((r) => r.route.startsWith('/api/') && r.route !== DEEP_HEALTH_ROUTE && !code.has(r.route)).map((r) => r.route).sort();
  const operations = audit
    .map((o) => ({ ...o, ...judgeTraffic(o.calls, o.s5xx, o.p95_ms) }))
    .sort((a, b) => RANK[b.status] - RANK[a.status] || b.calls - a.calls);
  const count = (st: Status) => routes.filter((r) => r.status === st).length;
  return {
    timingAt: timing?.at ?? null,
    routes,
    notInCode,
    operations,
    counts: { pass: count('pass'), warn: count('warn'), fail: count('fail'), unmeasured: count('unmeasured') },
  };
}

// ── /api/health (CVL-372 S4): what an outside monitor reads. ──
//
// application/health+json (draft-inadarei-api-health-check): status pass | warn | fail and a `checks`
// map. Deep checks are the ones whose silence nothing else would notice: the database, the ops
// [removed when published: a note that named a real site or a private business detail]

export interface HeartbeatRow {
  job: string;
  lastOk: string | null;
  lastCounts: Record<string, unknown> | null;
}

/** Minutes after which a heartbeat is stale: two missed 5-minute ticks plus one of slack. */
export const HEARTBEAT_MINUTES = Object.freeze({ 'ops-alerter': 15, 'ingest-canary': 15, rollup: 15 });

export function deepHealth(dbOk: boolean, rows: HeartbeatRow[], now: Date) {
  const checks: Record<string, Array<{ status: 'pass' | 'warn' | 'fail'; time: string; observedValue?: number | null; observedUnit?: string; output?: string }>> = {};
  const time = now.toISOString();
  checks['database:responsive'] = [{ status: dbOk ? 'pass' : 'fail', time, ...(dbOk ? {} : { output: 'The database did not answer.' }) }];
  for (const [job, limit] of Object.entries(HEARTBEAT_MINUTES)) {
    const row = rows.find((r) => r.job === job);
    const age = minutesSince(row?.lastOk ?? null, now);
    const fresh = age !== null && age <= limit;
    const entry: (typeof checks)[string][number] = {
      status: !dbOk ? 'fail' : fresh ? 'pass' : 'fail', time,
      observedValue: age === null ? null : Math.round(age), observedUnit: 'min since last ok run',
      ...(fresh ? {} : { output: age === null ? 'No ok run in the last day.' : `Last ok run ${Math.round(age)} min ago; limit ${limit} min.` }),
    };
    if (job === 'rollup' && fresh) {
      const lag = Number(row?.lastCounts?.lag_seconds);
      if (Number.isFinite(lag) && lag > ROLLUP_MAX_LAG_SECONDS) {
        entry.status = 'warn';
        entry.output = `Lag ${lag} s, limit ${ROLLUP_MAX_LAG_SECONDS} s.`;
      }
    }
    checks[`${job}:heartbeat`] = [entry];
  }
  const all = Object.values(checks).flat().map((c) => c.status);
  const status = all.includes('fail') ? 'fail' : all.includes('warn') ? 'warn' : 'pass';
  return { status, checks };
}
