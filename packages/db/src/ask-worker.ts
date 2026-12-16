/**
 * ASK-WORKER — the Railway service that does Ask's work (CVL-644, Ask S1; ADR 0002; started by scripts/ask-worker.ts).
 *
 * It claims the next queued step (ask-runner.ts claimNextStep, FOR UPDATE SKIP LOCKED), runs the handler for the
 * step's kind outside any transaction, and saves what it did (settleStep). Then the next one; when nothing is queued
 * it waits IDLE_MS and asks again. It connects as its own role, cvl_ask_worker (its Railway DATABASE_URL; migration 0529
 * grants it exactly the runner's columns and nothing else), never as cvl_cron or the dashboard role, and refuses to
 * start on any other login. When S3+ needs a site's data it calls the tools through the MCP door (HTTP, workspace-
 * scoped auth); the role is never granted an analytics table.
 *
 * FAILS CLOSED WITHOUT DATABASE_URL (R3-27). It never calls openDriver, whose deployed guard is the only thing between
 * a missing URL and an empty local pglite: a worker with no URL exits 2 and does nothing. Railway's restart policy and
 * the deploy logs make that visible; a quiet local database would not.
 *
 * ITS OWN POOL, CAPPED. ASK_WORKER_POOL_MAX connections, counted inside the production pool (the claim and the save
 * run one after the other, so one would do; two leave room for a slow release). S2 sets the value from measurement.
 *
 * S1'S ONE STEP KIND, `question`, IS A TRACER: it records that the worker received the question and ends the turn.
 * S3 (CVL-646) runs the real loop instead (apps/connect-server/lib/ask-loop.ts, executeTurn's worker form, R3-15):
 * this package never imports connect-server, so the entry (scripts/ask-worker.ts) builds the loop's handlers and
 * hands them in through `handlersFor`. STEP_HANDLERS stays the default when none are handed in.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { attachPoolErrorHandler, PgNodeDriver, type PgDriver } from './driver';
import { pgSsl } from './supabase-tls';
import { refuseProdDbOutsideProduction } from './prod-db-guard';
import { claimNextStep, LEASE_SECONDS, settleStep, type ClaimedStep, type StepResult } from './ask-runner';
import { revokeStepCredential, type Authority, type StepLease } from './ask-step-credential';
import { checkOwnership } from './ask-ownership';
import { mcpOrigin } from './ask-mcp-door';

/**
 * CVL-648: EVERY ENVIRONMENT VARIABLE THE WORKER READS, BY NAME (ask-worker-env.test.ts holds the worker's code to
 * this list, and scripts/railway-workers.mjs gives the Railway service exactly `required`).
 *   required  DATABASE_URL  the cvl_ask_worker pooler URL (0529). Missing: exit 2.
 *             ASK_MCP_URL   the MCP door's https origin, where each step calls its tools on its own credential.
 *                           Missing or not https: exit 2.
 *             ASK_WEB_URL, HEALTH_CHECK_TOKEN  S2: the web's deep health, read so the worker claims only while it
 *                           runs the web's build (releaseGate, fail closed).
 *             OPENROUTER_API_KEY  CVL-646: the real loop's model calls, read by the entry's handlers
 *                           (apps/connect-server/lib/ask-loop-worker.ts). Missing: the entry refuses to start (exit 1).
 *   optional  ASK_ROUTER_LIVE, ASK_ROUTER_SHADOW  S6 (CVL-650): exactly "1" lets Jev's pick set the lane, or only records
 *                           it (ask-loop-worker.ts). Unset: no pick, the why lane. (CVL-649 S5.3 removed ASK_MCP_CATALOGUE.)
 *   platform  set by Railway or the deploy, or absent: RAILWAY_REPLICA_ID (the worker id), CONVERTLYFT_DEPLOYED_SHA
 *             (the start line; S2: the release it must match), RAILWAY_GIT_COMMIT_SHA (its fallback), VERCEL_ENV (prod-db-guard: unset on Railway, so it never refuses there).
 *   neverRead the two Ask switches. CVL_ASK_ENABLED (and ASK_TEST_WORKSPACES) decide only whether a NEW turn may start,
 *             at the start route; the worker runs whatever is queued, so a running turn drains when the switch goes
 *             off. VITE_ASK is the dashboard build's: it only hides the UI.
 */
export const ASK_WORKER_ENV = {
  required: ['DATABASE_URL', 'ASK_MCP_URL', 'ASK_WEB_URL', 'HEALTH_CHECK_TOKEN', 'OPENROUTER_API_KEY'],
  optional: ['ASK_ROUTER_LIVE', 'ASK_ROUTER_SHADOW'],
  platform: ['RAILWAY_REPLICA_ID', 'CONVERTLYFT_DEPLOYED_SHA', 'RAILWAY_GIT_COMMIT_SHA', 'VERCEL_ENV'],
  neverRead: ['CVL_ASK_ENABLED', 'ASK_TEST_WORKSPACES', 'VITE_ASK'],
} as const;

/** The worker's own database role (migration 0529): never cvl_cron, never the dashboard role. */
export const ASK_WORKER_ROLE = 'cvl_ask_worker';
/** The worker's connection cap, inside the production pool. A tracer value; S2 sets it from measurement. */
export const ASK_WORKER_POOL_MAX = 2;
/**
 * S2: steps one worker runs at once. Its model and tool calls hold no connection, so this is not bounded by the pool.
 * ponytail: a fixed starting value; the load run (scripts/ask-load.ts) measures whether it keeps live first-step p75 in
 * the feel gate at ASK_LOAD_N, and the admin tab shows it (S27).
 */
export const ASK_WORKER_CONCURRENCY = 16;
/** How long an idle worker waits before it asks the queue again. A tracer value; S2 sets it from measurement. */
export const IDLE_MS = 1_000;
/** How long the loop waits after a failed claim or settle before it asks again. A tracer value, like IDLE_MS. */
export const ERROR_BACKOFF_MS = 5_000;
/** S2 (Orchestrator ruling, 1 Nov): the web's release is re-read at most once a minute. */
export const RELEASE_CHECK_MS = 60_000;
/** CVL-770: while the gate says no (a deploy gap), it reads again this often, so claiming resumes within seconds. */
export const RELEASE_OFF_CHECK_MS = 5_000;
/** CVL-770 (review #2130): a background read gets this long. Unanswered by then, the gate says no (fails closed, as an
 *  inline read did), and the read starts this much before the minute is up, so a yes is never older than ~a minute. */
export const RELEASE_READ_GRACE_MS = 10_000;

/**
 * S2: may this worker claim? Only while the web serves the build the worker runs: GET {webUrl}/api/health?deep=1 with
 * the health token, and its releaseId equals ownSha. FAILS CLOSED: unreachable, refused (404/401), no releaseId, or a
 * different one, and nothing is claimed. Re-read at most once per RELEASE_CHECK_MS; the log says when the answer
 * changes. deploy-prod moves the web and the worker to one SHA in one run; this covers the minutes between, and a web
 * rolled back by hand.
 */
export function releaseGate(opts: {
  webUrl: string;
  token: string;
  ownSha: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
}): () => Promise<boolean> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((line: string) => console.error(line));
  let checkedAt = -Infinity;
  let ok = false;
  let said = '';
  let reading: Promise<void> | null = null;
  // CVL-770 (owner 3 Nov, "a bit slow"): the read used to sit inline in the claim loop, so once a minute an idle worker
  // waited on the web's deep health (up to 10 s) before claiming (step 1's claim p95 was 3.9 s), and while it said no it
  // waited a whole minute to look again after a deploy. Now: claiming, it answers at once and re-reads in the background
  // once a minute; not claiming, it re-reads (and waits for the answer) every RELEASE_OFF_CHECK_MS.
  const read = async () => {
    let why: string;
    try {
      const res = await fetchImpl(`${opts.webUrl}/api/health?deep=1`, { headers: { authorization: `Bearer ${opts.token}` }, signal: AbortSignal.timeout(10_000) });
      const body = (await res.json().catch(() => null)) as { releaseId?: unknown } | null;
      const release = typeof body?.releaseId === 'string' ? body.releaseId : null;
      ok = release !== null && release === opts.ownSha;
      why = ok ? `the web serves ${opts.ownSha.slice(0, 8)}, claiming` : release ? `the web serves ${release.slice(0, 8)}, not ${opts.ownSha.slice(0, 8)}: not claiming` : `the web's health answered ${res.status} with no release: not claiming`;
    } catch (error) {
      ok = false;
      why = `the web's health could not be read (${String((error as Error)?.message ?? error).slice(0, 120)}): not claiming`;
    }
    if (why !== said) log(`ask-worker: ${why}`);
    said = why;
  };
  return async () => {
    const age = now() - checkedAt;
    if (ok) {
      // A read in flight: the last yes stands only while the read is young. One that has not answered in the grace
      // (hung, or slower than its own timeout) stops claiming until it does: closed, as the inline read was.
      if (reading) return age <= RELEASE_READ_GRACE_MS;
      if (age < RELEASE_CHECK_MS - RELEASE_READ_GRACE_MS) return ok;
      checkedAt = now();
      reading = read().finally(() => { reading = null; });
      return ok;
    }
    if (age < RELEASE_OFF_CHECK_MS) return ok;
    checkedAt = now();
    await (reading ??= read().finally(() => { reading = null; }));
    return ok;
  };
}

/**
 * CVL-648: what each step acts with. The worker holds no member credential: before the handler runs, the authority of
 * the member who asked is re-derived from the live seat and account rows (0534), and the handler gets the lease it
 * mints the step's credential with (ask-step-credential.ts, ask-mcp-door.ts). Never a token: each step mints its own.
 * S2 (CVL-645): `signal` aborts at the step's deadline (HANDLER_DEADLINE_MS): every model and tool call it makes must
 * pass it on and stop, because what the handler returns after it is never saved and the step runs again.
 */
export interface StepContext {
  lease: StepLease;
  authority: Extract<Authority, { ok: true }>;
  signal: AbortSignal;
}

export type StepHandler = (step: ClaimedStep, ctx: StepContext) => Promise<StepResult>;

/**
 * Review-1984 M1: a handler's time is its lease less a margin. At the deadline its signal aborts and nothing it returns
 * is saved; the lease lapses and the step is claimed again (attempt + 1, up to MAX_ATTEMPTS), so a step that outruns
 * its lease never saves twice, and one that honours the signal never runs beside its own retry.
 */
export const HANDLER_DEADLINE_MS = (LEASE_SECONDS - 30) * 1_000;

/** S1's tracer: the worker received the question. Records its length and page, never its text, on the research trail. */
async function tracerStep(step: ClaimedStep): Promise<StepResult> {
  const question = typeof step.input.question === 'string' ? step.input.question : '';
  return {
    outcome: 'ok',
    visible: { label: 'Question received' },
    output: { tracer: true, question_chars: question.length, page: step.input.page ?? null },
  };
}

export const STEP_HANDLERS: Readonly<Record<string, StepHandler>> = { question: tracerStep };

/**
 * Claim one step and save what its handler did. An unknown kind fails closed: the step and its turn end failed.
 *
 * CVL-648: the member's authority is re-derived first (ask-ownership.ts); a member who lost the seat, the ai_spend
 * right or whose account is suspended gets no step run: the turn ends `access_revoked`, the reason on the research
 * trail. Whatever happens, every credential minted for the step is revoked before the step is saved.
 */
export async function runOnce(
  db: PgDriver,
  workerId: string,
  handlers: Readonly<Record<string, StepHandler>> = STEP_HANDLERS,
  log: (line: string) => void = (line) => console.error(line),
): Promise<'idle' | 'settled' | 'stale' | 'timed_out'> {
  const step = await claimNextStep(db, workerId);
  if (!step) return 'idle';
  return runClaimed(db, workerId, step, handlers, HANDLER_DEADLINE_MS, log);
}

/**
 * Run a claimed step's handler and save what it did (S2: the half of runOnce that runs while other steps do too).
 * CVL-648: first the asker's authority is re-derived (checkOwnership); the step's credential is revoked on every exit.
 */
export async function runClaimed(
  db: PgDriver,
  workerId: string,
  step: ClaimedStep,
  handlers: Readonly<Record<string, StepHandler>> = STEP_HANDLERS,
  deadlineMs: number = HANDLER_DEADLINE_MS,
  log: (line: string) => void = (line) => console.error(line),
): Promise<'settled' | 'stale' | 'timed_out'> {
  const lease: StepLease = { stepId: step.id, leaseOwner: workerId, attempt: step.attempt };
  const handler = Object.hasOwn(handlers, step.kind) ? handlers[step.kind] : undefined;
  let result: StepResult;
  try {
    const owned = await checkOwnership(db, lease);
    if (!owned.run) {
      result = owned.pause
        ? { outcome: 'failed', visible: null, output: { error: 'access_revoked', reason: owned.reason }, error: 'access_revoked' }
        : { outcome: 'failed', visible: null, output: { error: 'no_lease' } };
    } else if (!handler) {
      result = { outcome: 'failed', visible: null, output: { error: 'unknown_step_kind', kind: step.kind } };
    } else {
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(new Error('the step reached its deadline')), deadlineMs);
      try {
        result = await handler(step, { lease, authority: owned.authority, signal: deadline.signal });
      } catch (error) {
        result = { outcome: 'failed', visible: null, output: { error: String((error as Error)?.message ?? error).slice(0, 500) } };
      } finally {
        clearTimeout(timer);
      }
      if (deadline.signal.aborted) return 'timed_out';
    }
  } finally {
    // Every exit: done, failed, refused, timed out, or a throw above. A token that cannot be revoked dies at its lease.
    await revokeStepCredential(db, lease).catch((error: unknown) =>
      log(`ask-worker: could not revoke step ${step.id}'s credential: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  }
  return (await settleStep(db, workerId, step, result)) ? 'settled' : 'stale';
}

/**
 * Run steps until `signal` aborts. A failed claim or settle (a deadlock, a lost connection, a busy pool) is logged and
 * backed off, and the loop goes on: a database error never ends the process. A step whose settle failed keeps its
 * lease until it expires (S2 reclaims it).
 */
export async function runWorker(opts: {
  db: PgDriver;
  workerId: string;
  signal: AbortSignal;
  idleMs?: number;
  errorBackoffMs?: number;
  handlers?: Readonly<Record<string, StepHandler>>;
  /** S2: checked before each claim (releaseGate); false = claim nothing this round. */
  mayClaim?: () => Promise<boolean>;
  /** S2: steps this worker runs at once (ASK_WORKER_CONCURRENCY). */
  concurrency?: number;
  log?: (line: string) => void;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<void> {
  const log = opts.log ?? ((line: string) => console.error(line));
  const wait = opts.sleepFn ?? ((ms: number) => sleep(ms, undefined, { signal: opts.signal }).catch(() => {}));
  const most = Math.max(1, opts.concurrency ?? ASK_WORKER_CONCURRENCY);
  // S2: up to `most` steps in hand at once. A step spends its time in model and tool calls that hold no database
  // connection, so one worker keeps several going on its capped pool; every claim still takes the most urgent step
  // (live before background). On a stop no new step is claimed, and the ones in hand finish (or keep their leases).
  const inHand = new Set<Promise<void>>();
  let backOff = false;
  const failed = (error: unknown) => {
    log(`ask-worker: step loop failed, backing off: ${String((error as Error)?.message ?? error).slice(0, 300)}`);
  };
  // A step whose save failed keeps its lease until it lapses (then any worker takes it back); the loop backs off first.
  const settleLogged = (p: Promise<unknown>) => p.then(() => {}, (error: unknown) => { failed(error); backOff = true; });
  while (!opts.signal.aborted) {
    if (backOff) {
      backOff = false;
      await wait(opts.errorBackoffMs ?? ERROR_BACKOFF_MS);
      continue;
    }
    if (inHand.size >= most) {
      await Promise.race(inHand);
      continue;
    }
    if (opts.mayClaim && !(await opts.mayClaim())) {
      await wait(opts.idleMs ?? IDLE_MS);
      continue;
    }
    let step: ClaimedStep | null;
    try {
      step = await claimNextStep(opts.db, opts.workerId);
    } catch (error) {
      failed(error);
      await wait(opts.errorBackoffMs ?? ERROR_BACKOFF_MS);
      continue;
    }
    if (!step) {
      // Nothing queued: wait for a step in hand to finish, or the idle pause, whichever comes first.
      await (inHand.size > 0 ? Promise.race([...inHand, wait(opts.idleMs ?? IDLE_MS)]) : wait(opts.idleMs ?? IDLE_MS));
      continue;
    }
    const running: Promise<void> = settleLogged(runClaimed(opts.db, opts.workerId, step, opts.handlers, HANDLER_DEADLINE_MS, log)).finally(() => inHand.delete(running));
    inHand.add(running);
  }
  await Promise.all(inHand);
}

/** The worker's own pool: capped, TLS as every production connection, a bounded connect wait. */
export function workerPoolConfig(url: string): pg.PoolConfig {
  return { connectionString: url, ssl: pgSsl(url), max: ASK_WORKER_POOL_MAX, connectionTimeoutMillis: 10_000 };
}

/**
 * CVL-825 diagnostic (Orch GO, 8 Nov 16:31Z). On Railway a deploy's SIGTERM never reached the worker: no "stopping" line,
 * REMOVED when the 300 s drain ran out, and the worker is pid 33/34, not PID 1, under npm and a direct vite-node start
 * alike. One line at start names the worker, its parent and PID 1 by their command lines (/proc/<pid>/cmdline; a
 * question mark where /proc cannot be read). The next deploy then shows whether PID 1 passes the signal on, and the
 * fix (an exec prefix, or an init) follows from that.
 */
export function processTree(read: (path: string) => string = (p) => readFileSync(p, 'utf8'), pid = process.pid, ppid = process.ppid): string {
  const cmd = (p: number): string => {
    try {
      return read(`/proc/${p}/cmdline`).split('\0').filter(Boolean).join(' ').slice(0, 160) || '?';
    } catch {
      return '?';
    }
  };
  return `pid ${pid}, parent ${ppid} (${cmd(ppid)}), pid 1 (${cmd(1)})`;
}

/** One worker id per process: the replica (or host), the pid, and a random tail. */
export function workerIdOf(env: Record<string, string | undefined>): string {
  return `${env.RAILWAY_REPLICA_ID ?? hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
}

/**
 * CVL-825: the worker's stop is the only SIGTERM and SIGINT listener. vite-node starts a Vite server, and Vite listens
 * for SIGTERM to close it and process.exit() at once, which would end the worker before the step in hand finishes.
 * The worker lives until the process ends, so the listeners from before are never put back.
 */
export function takeStopSignals(stop: () => void): void {
  for (const s of ['SIGTERM', 'SIGINT'] as const) {
    process.removeAllListeners(s);
    process.on(s, stop);
  }
}

/** Start the worker. Returns the process exit code: 2 = refused to start (no DATABASE_URL). */
export async function startAskWorker(
  env: Record<string, string | undefined>,
  deps: {
    openDb?: (config: pg.PoolConfig) => PgDriver;
    run?: (db: PgDriver, workerId: string, signal: AbortSignal, handlers: Readonly<Record<string, StepHandler>>) => Promise<void>;
    /**
     * CVL-646: the step handlers, built on the worker's own pool (the real loop records its model calls through it).
     * The entry (scripts/ask-worker.ts) passes the loop's; absent, S1's tracer runs.
     */
    handlersFor?: (db: PgDriver) => Readonly<Record<string, StepHandler>>;
    /** S2: how a stop arrives. Default: SIGTERM or SIGINT (takeStopSignals, CVL-825). */
    onStop?: (stop: () => void) => void;
    log?: (line: string) => void;
  } = {},
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const url = env.DATABASE_URL?.trim();
  if (!url) {
    log('ask-worker: DATABASE_URL is not set; refusing to start (there is no local fallback)');
    return 2;
  }
  // CVL-648: without the MCP door no step can read anything; fail closed now rather than on every tool call.
  if (!mcpOrigin(env.ASK_MCP_URL)) {
    log('ask-worker: ASK_MCP_URL is not an https address; refusing to start (steps call their tools through the MCP door)');
    return 2;
  }
  refuseProdDbOutsideProduction(url, env);
  // S2: the worker claims only while the web serves its build (releaseGate), so it needs the web's address, the health
  // token and its own SHA. Without any of them it could never claim: it refuses to start and names what is missing.
  const webUrl = env.ASK_WEB_URL?.trim().replace(/\/+$/, '') ?? '';
  const healthToken = env.HEALTH_CHECK_TOKEN?.trim() ?? '';
  const ownSha = (env.CONVERTLYFT_DEPLOYED_SHA ?? env.RAILWAY_GIT_COMMIT_SHA)?.trim() ?? '';
  const missing = [!/^https:\/\/[^/]+$/.test(webUrl) && 'ASK_WEB_URL (an https origin)', !healthToken && 'HEALTH_CHECK_TOKEN', !/^[0-9a-f]{40}$/.test(ownSha) && 'CONVERTLYFT_DEPLOYED_SHA (the 40-hex commit)'].filter(Boolean);
  if (missing.length > 0) {
    log(`ask-worker: ${missing.join(', ')} not set; refusing to start (it could never claim a step)`);
    return 2;
  }
  const db = (deps.openDb ?? ((c) => new PgNodeDriver(attachPoolErrorHandler(new pg.Pool(c)))))(workerPoolConfig(url));
  // Its own role or nothing (security audit of #1863): a URL for cvl_cron, the login every Railway job shares, or for
  // any other role, is refused before a single step is claimed.
  const [who] = await db.query<{ role: string }>('select current_user as role');
  if (who?.role !== ASK_WORKER_ROLE) {
    log(`ask-worker: connected as ${who?.role ?? 'nobody'}, not ${ASK_WORKER_ROLE}; refusing to start (DATABASE_URL must be the ${ASK_WORKER_ROLE} pooler user)`);
    if (!deps.openDb) await db.close();
    return 2;
  }
  const workerId = workerIdOf(env);
  log(`ask-worker: started ${workerId} on ${env.CONVERTLYFT_DEPLOYED_SHA ?? 'an unknown build'}, pool max ${ASK_WORKER_POOL_MAX}`);
  log(`ask-worker: process ${processTree()}`); // CVL-825: what PID 1 is, so a deploy's SIGTERM can be traced
  // S2: on SIGTERM (a deploy, a scale-down) stop claiming. The step in hand finishes if it can; one that cannot keeps
  // its lease until the lease ends in DB time, and the next worker takes it back (claimNextStep). Nothing is released
  // early: a lease given up before its step is known to be unsent could send a write twice.
  const stopping = new AbortController();
  const stop = () => {
    if (stopping.signal.aborted) return;
    log('ask-worker: stopping: no new steps are claimed; a running step keeps its lease until it ends');
    stopping.abort();
  };
  (deps.onStop ?? takeStopSignals)(stop);
  const mayClaim = releaseGate({ webUrl, token: healthToken, ownSha, log });
  const run = deps.run ?? ((d, id, signal, handlers) => runWorker({ db: d, workerId: id, signal, mayClaim, handlers }));
  try {
    await run(db, workerId, stopping.signal, deps.handlersFor ? deps.handlersFor(db) : STEP_HANDLERS);
  } finally {
    if (!deps.openDb) await db.close();
  }
  return 0;
}
