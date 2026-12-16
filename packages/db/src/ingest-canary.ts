/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * 2026-10-16: ingest silently lost about 60% of events for about 20 minutes, and the ops alerter
 * shared the poisoned pool and skipped its ticks, so nobody was told. This is the check that does
 * not lean on the alerter. Each run (scripts/ingest-canary.ts, a Railway cron) posts five
 * synthetic events through the real public ingest route — one request each, like five tag posts —
 * reads them back from events_v2 by their ids, and pages Telegram ITSELF, through the same
 * send-only ops bot the alerter uses (ops-telegram.ts):
 *
 *   - two or more of the five lost, two runs in a row  -> one page; RECOVERED when all arrive;
 *   - the ops alerter's newest job_runs marker older than 15 minutes -> one page; RECOVERED.
 *
 * State between runs is this job's own job_runs row (`counts`), read back first thing; there is
 * no table of its own. The script opens one short-lived connection, never the shared pool.
 *
 * THE EVENTS COUNT NOWHERE (.archive/web/tests/ingest-canary-exclusion.test.ts proves it):
 * each carries the canary workspace's device mark, so ingest stores it `is_internal` and every
 * report, rollup and the daily agent skip it; none carries a session id, so no session row is
 * opened and the usage meter (sessions) has nothing to count. A run whose events land without
 * the mark is a FAILED run, named in its detail — it would be counting as a real visit.
 */
import { randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';
import { ALERTER_JOB } from './ops-alerter';
import type { Delivery, OpsSender } from './ops-telegram';

export const CANARY_JOB = 'ingest-canary';
export const CANARY_EVENTS = 5;
/** A run is bad when at least this many of the five are lost. */
export const LOST_TO_PAGE = 2;
/** Bad runs in a row before the page. */
export const BAD_RUNS_TO_PAGE = 2;
/** The alerter runs every 5 minutes; three missed ticks is silent (job-registry.mjs's rule). */
export const ALERTER_SILENT_MINUTES = 15;
/** The tag's own door (apps/connect-server/lib/snippet.ts INGEST_ENDPOINT). */
export const DEFAULT_INGEST_URL = 'https://convertlyft.example/api/ingest';
export const CANARY_EVENT_KEY = 'cvl_ingest_canary';
/** One anonymous visitor for every run, so the canary workspace holds one visitor row. */
export const CANARY_VISITOR = 'cvl-ingest-canary';
/** Browser-shaped: Node's default agent strings are on the ingest bot denylist (ua-denylist.ts). */
export const CANARY_USER_AGENT = 'Mozilla/5.0 (compatible; convertlyft-ingest-canary/1.0)';
/** How long a run waits for its events to show in events_v2, and how often it looks. */
export const READ_BACK_WAIT_MS = 15_000;
export const READ_BACK_EVERY_MS = 3_000;

export interface CanaryConfig {
  url: string;
  key: string;
  deviceMark: string;
}

/** What one run keeps in its job_runs `counts`; the next run reads it back. */
export interface CanaryState {
  run_id: string;
  sent: number;
  found: number;
  lost: number;
  not_internal: number;
  statuses: Record<string, number>;
  bad_streak: number;
  failing_since: string | null;
  ingest_paged: boolean;
  alerter_last_run: string | null;
  alerter_paged: boolean;
  messages: Record<Delivery, number>;
}

export interface CanaryRecord {
  job: string;
  outcome: 'ok' | 'failed';
  counts: Record<string, unknown>;
  detail: string | null;
}

export interface CanaryStore {
  lastState(): Promise<CanaryState | null>;
  workspaceForKey(key: string): Promise<string | null>;
  readBack(workspaceId: string, eventIds: string[], since: string): Promise<Array<{ event_id: string; is_internal: boolean }>>;
  lastRunAt(job: string): Promise<string | null>;
  record(record: CanaryRecord): Promise<void>;
}

export interface CanaryDeps {
  store: CanaryStore;
  sender: OpsSender;
  fetchImpl?: typeof fetch;
  config: CanaryConfig;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  runId?: string;
}

export interface CanaryResult {
  sent: number;
  found: number;
  lost: number;
  notInternal: number;
  messages: string[];
  errors: string[];
}

/** The job's settings from the environment, or the names that are missing (never a value). */
export function canaryConfig(env: Record<string, string | undefined> = process.env): CanaryConfig | { missing: string[] } {
  const key = env.CANARY_WORKSPACE_KEY?.trim() ?? '';
  const deviceMark = env.CANARY_DEVICE_MARK?.trim() ?? '';
  const missing = [!key && 'CANARY_WORKSPACE_KEY', !deviceMark && 'CANARY_DEVICE_MARK'].filter((n): n is string => Boolean(n));
  if (missing.length) return { missing };
  return { url: env.CANARY_INGEST_URL?.trim() || DEFAULT_INGEST_URL, key, deviceMark };
}

/** The five events of one run: the tag's shape, the mark top-level, no session id. */
export function canaryEvents(config: CanaryConfig, runId: string, now: Date) {
  return Array.from({ length: CANARY_EVENTS }, (_, seq) => ({
    workspace_key: config.key,
    event_key: CANARY_EVENT_KEY,
    event_id: randomUUID(),
    visitor_id: CANARY_VISITOR,
    occurred_at: now.toISOString(),
    device_mark: config.deviceMark,
    properties: { canary_run: runId, canary_seq: seq, path: '/__cvl_ingest_canary' },
  }));
}

/** With no database there is no state to hold a page to once, so it goes out at most every half hour. */
export function pageUnreachableNow(now: Date): boolean {
  return now.getUTCMinutes() % 30 < 5;
}

export function unreachableMessage(error: unknown): string {
  return (
    `Demo-site-12 cannot reach the database (${String((error as Error)?.name ?? 'error')}). ` +
    'It cannot check ingest or the ops alerter until it can. Repeats every 30 min while this lasts.'
  );
}

const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
const minutesBetween = (from: string, to: Date) => Math.max(0, Math.round((to.getTime() - Date.parse(from)) / 60_000));
const tally = (statuses: number[]) =>
  statuses.reduce<Record<string, number>>((out, s) => ({ ...out, [String(s)]: (out[String(s)] ?? 0) + 1 }), {});
const answers = (statuses: Record<string, number>) =>
  Object.entries(statuses).map(([s, n]) => `${s === '0' ? 'no answer' : s} x${n}`).join(', ');

/**
 * One paged condition across runs: open when it becomes true (and is allowed to page), recover
 * when it clears. `paged` follows delivery: a page that did not go out is tried again next run.
 */
async function transition(
  sender: OpsSender,
  rule: string,
  at: string,
  was: boolean,
  failing: boolean,
  mayOpen: boolean,
  open: () => string,
  recover: () => string,
  sent: string[],
  delivered: Record<Delivery, number>,
): Promise<boolean> {
  const text = failing && mayOpen && !was ? open() : !failing && was ? recover() : null;
  if (text === null) return failing ? was : false;
  // CVL-379: one CVA task per condition (group = rule); the ops bot marks a P1 open ACT NOW.
  const d = await sender.send(text, { rule, kind: failing ? 'open' : 'recover', dedupKey: rule, group: rule, incidentId: null, at });
  delivered[d] += 1;
  if (d === 'sent') sent.push(text);
  return failing ? d === 'sent' : d !== 'sent';
}

export async function runIngestCanary(deps: CanaryDeps): Promise<CanaryResult> {
  const { store, sender, config } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const clock = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const runId = deps.runId ?? randomUUID();
  const started = clock();
  const errors: string[] = [];
  const sentMessages: string[] = [];
  const delivered: Record<Delivery, number> = { sent: 0, not_connected: 0, failed: 0 };
  let statuses: number[] = [];
  let found: Array<{ event_id: string; is_internal: boolean }> = [];
  let prev: CanaryState | null = null;
  let state: CanaryState | null = null;
  try {
    prev = await store.lastState();
    const workspaceId = await store.workspaceForKey(config.key);
    if (!workspaceId) throw new Error('CANARY_WORKSPACE_KEY matches no workspace');

    const events = canaryEvents(config, runId, started);
    for (const event of events) {
      try {
        const res = await fetchImpl(config.url, {
          method: 'POST',
          headers: { 'content-type': 'text/plain', 'user-agent': CANARY_USER_AGENT },
          body: JSON.stringify(event),
          signal: AbortSignal.timeout(10_000),
        });
        statuses.push(res.status);
      } catch {
        statuses.push(0);
      }
    }
    const ids = events.map((e) => e.event_id);
    const since = new Date(started.getTime() - 5 * 60_000).toISOString();
    for (let waited = 0; ; waited += READ_BACK_EVERY_MS) {
      found = await store.readBack(workspaceId, ids, since);
      if (found.length >= ids.length || waited >= READ_BACK_WAIT_MS) break;
      await sleep(READ_BACK_EVERY_MS);
    }
    const now = clock();
    const lost = CANARY_EVENTS - found.length;
    const notInternal = found.filter((r) => !r.is_internal).length;
    if (notInternal > 0) {
      errors.push(`${notInternal} canary event(s) landed without is_internal: the device mark was not honoured, so they count as real traffic`);
    }

    const bad = lost >= LOST_TO_PAGE;
    const streak = bad ? (prev?.bad_streak ?? 0) + 1 : 0;
    const failingSince = bad ? (prev?.bad_streak ? (prev.failing_since ?? now.toISOString()) : started.toISOString()) : null;
    const counts = tally(statuses);
    const ingestPaged = await transition(
      sender,
      'ingest_canary',
      now.toISOString(),
      prev?.ingest_paged ?? false,
      bad,
      streak >= BAD_RUNS_TO_PAGE,
      () =>
        `Ingest is losing events. The canary sent ${CANARY_EVENTS} test events through ${config.url} and ` +
        `${lost} of ${CANARY_EVENTS} never reached the database — ${streak} runs in a row, failing since ` +
        `${utc(failingSince!)}. Answers this run: ${answers(counts)}.`,
      () =>
        `RECOVERED: ingest. The canary's ${CANARY_EVENTS - lost} of ${CANARY_EVENTS} test events arrived. ` +
        `It was failing since ${prev?.failing_since ? `${utc(prev.failing_since)} (${minutesBetween(prev.failing_since, now)} min)` : 'an earlier run'}.`,
      sentMessages,
      delivered,
    );

    const alerterAt = await store.lastRunAt(ALERTER_JOB);
    const silent = alerterAt === null || minutesBetween(alerterAt, now) > ALERTER_SILENT_MINUTES;
    const alerterPaged = await transition(
      sender,
      'alerter_silent',
      now.toISOString(),
      prev?.alerter_paged ?? false,
      silent,
      true,
      () =>
        alerterAt === null
          ? 'The ops alerter has no run on record. Its alerts are not being checked.'
          : `The ops alerter is silent: its last run was ${utc(alerterAt)}, ${minutesBetween(alerterAt, now)} min ago. Its alerts are not being checked.`,
      () => `RECOVERED: the ops alerter ran at ${utc(alerterAt!)}.`,
      sentMessages,
      delivered,
    );

    state = {
      run_id: runId,
      sent: CANARY_EVENTS,
      found: found.length,
      lost,
      not_internal: notInternal,
      statuses: counts,
      bad_streak: streak,
      failing_since: ingestPaged && !bad ? (prev?.failing_since ?? null) : failingSince,
      ingest_paged: ingestPaged,
      alerter_last_run: alerterAt,
      alerter_paged: alerterPaged,
      messages: delivered,
    };
  } catch (error) {
    errors.push(String((error as Error)?.message ?? error).slice(0, 300));
  }
  // A run that could not judge keeps the previous run's paging state, so it neither re-pages nor
  // "recovers" anything.
  const counts = state ?? { ...(prev ?? {}), run_id: runId, sent: statuses.length, found: found.length, statuses: tally(statuses), messages: delivered };
  await store
    .record({ job: CANARY_JOB, outcome: errors.length ? 'failed' : 'ok', counts: counts as unknown as Record<string, unknown>, detail: errors.length ? errors.join(' | ') : null })
    .catch((error: unknown) => errors.push(`run marker not recorded: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  return {
    sent: statuses.length,
    found: found.length,
    lost: state?.lost ?? CANARY_EVENTS - found.length,
    notInternal: state?.not_internal ?? 0,
    messages: sentMessages,
    errors,
  };
}

/** The store's reads, on one connection. `record` is the caller's (recordJobRun). */
export function pgCanaryReads(db: PgDriver): Omit<CanaryStore, 'record'> {
  return {
    async lastState() {
      const rows = await db.query<{ counts: CanaryState }>(
        `SELECT counts FROM job_runs WHERE job = $1 ORDER BY ran_at DESC LIMIT 1`,
        [CANARY_JOB],
      );
      return rows[0]?.counts ?? null;
    },
    async workspaceForKey(key) {
      const rows = await db.query<{ id: string }>(`SELECT id::text AS id FROM workspaces WHERE public_key = $1`, [key]);
      return rows[0]?.id ?? null;
    },
    async readBack(workspaceId, eventIds, since) {
      // The primary key (workspace_id, event_id, received_at) answers this; `since` bounds the partitions.
      return db.query<{ event_id: string; is_internal: boolean }>(
        `SELECT event_id::text AS event_id, is_internal FROM events_v2
          WHERE workspace_id = $1 AND event_id = ANY($2::uuid[]) AND received_at >= $3::timestamptz`,
        [workspaceId, eventIds, since],
      );
    },
    async lastRunAt(job) {
      const rows = await db.query<{ at: string | null }>(
        `SELECT to_char(max(ran_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at FROM job_runs WHERE job = $1`,
        [job],
      );
      return rows[0]?.at ?? null;
    },
  };
}
