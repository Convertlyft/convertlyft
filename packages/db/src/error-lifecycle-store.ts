/**
 * The Errors room's lifecycle against the database (docs/design/errors-room-2026-09-25.md §7.1–7.2,
 * Q4; Task 9). The arithmetic — Sentry's, ported — is `error-lifecycle.ts`; this reads what it needs
 * and writes what it decides.
 *
 *  - `sweepErrorLifecycle` runs on the 5-minute watch sweep (scripts/watch-sweep.ts): `new` → `ongoing`
 *    after 7 days; `new`/`ongoing` → `escalating` over the forecast (or, under a day old, over the
 *    workspace's 95th percentile); `escalating` → `ongoing` once back under; set aside until escalating
 *    or until a condition → back. It returns EVERY transition it made (Ruling R5) — the notification
 *    input story 13 builds on — and each one writes an `issue_activity` state row in the same
 *    transaction.
 *  - `forecastErrors` runs weekly (scripts/errors-forecast.ts) and stores each open issue's 14 daily
 *    ceilings in `issue_groups.forecast`. The sweep reads that, and when it is missing or older than
 *    Sentry's 14-day TTL makes one and SAVES it, as Sentry does — so the ceiling holds still.
 *  - The fix verdict (§7.3–7.4, Task 10; error-verdict-store.ts) is read FIRST in the same sweep:
 *    stayed fixed and came back are returned here as `StateChange`s too, and an issue the verdict
 *    closes is not also moved by escalation.
 *
 * WHAT COUNTS. An `events_v2` row whose `issue_fingerprint` names the group: never an own visit
 * ('own:' prefix, Ruling R1 — the bare-fingerprint join cannot match one), never an internal event.
 * A merged group's events count into its target, one hop, exactly as ingest and the /errors read
 * count them (apps/web/errors-sql.mjs); a merged-away group is not moved itself.
 *
 * THE NEW-ISSUE 95TH PERCENTILE (the plan's decision, 2026-09-29; narrowed by the controller's ruling
 * in fix round 1): over every non-empty (issue, hour) bucket of the workspace's error events in the
 * last 7 days — every group, set aside or not, never an own visit, and NEVER a group first seen within
 * the last 24 hours, so a new issue is never measured against its own hours. See
 * `workspaceP95PerHour` for how it differs from Sentry's.
 *
 * RACE. A transition is written only if the row still holds the status and substatus it was decided
 * from, so an owner's set-aside or an ingest "came back" landing mid-sweep is never overwritten and
 * never reported as a change the sweep made.
 */
import type { PgDriver } from './driver';
import { JOIN_NETWORK_LOADS_FLAG, joinNetworkLoads } from './error-join';
import { hostOf, isSetAside, siteHostsFor, type ErrorKind, type ErrorOwner } from './error-owner';
import { fileLoads, siteFileLoads, type FileLoads, type SourceMapFetchDeps } from './source-map-fetch';
import {
  BUCKETS_PER_GROUP,
  MAX_NEW_ESCALATION_AGE_HOURS,
  TRANSITION_AFTER_DAYS,
  issueForecast,
  nextLifecycleStep,
  thresholdInForce,
  workspaceP95PerHour,
  type IssueFacts,
  type LifecycleStep,
  type StateChange,
  type StoredForecast,
} from './error-lifecycle';
import { applyFixClose, fixCloses } from './error-verdict-store';
import { isFlagOn } from './runtime-flags';

const HOUR_MS = 3_600_000;

/** Which group each fingerprint counts into — its merge target while that exists, else itself — and when that was first seen. */
const GROUPS = `grp as (select g.fingerprint, coalesce(t.fingerprint, g.fingerprint) as into_fp,
    coalesce(t.first_seen, g.first_seen) as into_first_seen
  from issue_groups g
  left join issue_groups t on t.workspace_id = $1 and t.fingerprint = g.merged_into
  where g.workspace_id = $1)`;

/** Not merged into a group that still exists. */
const UNMERGED = `not exists (select 1 from issue_groups t where t.workspace_id = $1 and t.fingerprint = g.merged_into)`;
/** What the sweep may move. */
const SWEPT = `(g.status in ('new', 'ongoing', 'escalating')
  or (g.status = 'ignored' and g.substatus in ('until_escalating', 'until_condition')))`;
/** Open: not resolved, not set aside for good — the issues whose escalation reads a forecast. */
const OPEN = `(g.status in ('new', 'ongoing', 'escalating', 'regressed')
  or (g.status = 'ignored' and g.substatus = 'until_escalating'))`;

/**
 * Events per (group, whole hours before $2) over the last $3 hours; h = 0 is the last 60 minutes, and
 * an event stamped a little in the future counts there. The `received_at` bound drops no row in the
 * window — ingest clamps `occurred_at` to at most 5 minutes after `received_at` — and it is the
 * partition key, so old partitions are never read.
 */
const BUCKETS_SQL = `with ${GROUPS}
select gr.into_fp as fingerprint, gr.into_first_seen as first_seen,
  greatest(0, floor(extract(epoch from ($2::timestamptz - e.occurred_at)) / 3600))::int as h,
  count(*)::int as n
from events_v2 e
join grp gr on gr.fingerprint = e.issue_fingerprint
where e.workspace_id = $1 and not e.is_internal
  and e.occurred_at > $2::timestamptz - $3::int * interval '1 hour'
  and e.received_at > $2::timestamptz - ($3::int + 1) * interval '1 hour'
  and ($4::text[] is null or gr.into_fp = any ($4::text[]))
group by 1, 2, 3`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * 710k index entries of the live partition and hit the 60 s statement cap. The same events are in rollup_hour, which
 * the rollup writer (apps/web/rollup-write-sql.mjs) folds every five minutes: grain 'exc' (k2 = fingerprint) and grain
 * 'res' (k1 = fingerprint where k3 = 'true'), both not internal, `own:` left out, by the UTC clock hour of occurred_at.
 * They hold every event received up to the site's events_wm (rollup_state); the events received after it are read raw
 * (the tail), so the count is exact whatever the writer's state. A site the writer never reached reads all raw.
 * Hours are whole clock hours before $2's hour: h = 0 is the current clock hour (an event stamped a little in the
 * future counts there), the window is the $3 clock hours ending with it. `own:` fingerprints are left out of the tail
 * as the rollup leaves them out: ingest never makes an issue of one (Ruling R1).
 */
export const ROLLUP_BUCKETS_SQL = `with ${GROUPS},
nh as (select date_trunc('hour', $2::timestamptz at time zone 'UTC') as h),
st as (select coalesce((select events_wm from rollup_state where workspace_id = $1), '-infinity'::timestamptz) as w),
ev as (
  select r.k2 as fp, r.hour, r.n from rollup_hour r
   where r.workspace_id = $1 and r.grain = 'exc' and r.k2 is not null
     and r.hour > (select h from nh) - $3::int * interval '1 hour'
  union all
  select r.k1, r.hour, r.n from rollup_hour r
   where r.workspace_id = $1 and r.grain = 'res' and r.k3 = 'true'
     and r.hour > (select h from nh) - $3::int * interval '1 hour'
  union all
  select e.issue_fingerprint, date_trunc('hour', e.occurred_at at time zone 'UTC'), 1 from events_v2 e
   where e.workspace_id = $1 and not e.is_internal and e.issue_fingerprint is not null and e.issue_fingerprint not like 'own:%'
     and e.received_at > (select w from st)
     and e.received_at > $2::timestamptz - ($3::int + 1) * interval '1 hour'
     and e.occurred_at >= ((select h from nh) - ($3::int - 1) * interval '1 hour') at time zone 'UTC')
select gr.into_fp as fingerprint, gr.into_first_seen as first_seen,
  greatest(0, extract(epoch from (select h from nh) - ev.hour) / 3600)::int as h, sum(ev.n)::int as n
from ev join grp gr on gr.fingerprint = ev.fp
where ($4::text[] is null or gr.into_fp = any ($4::text[]))
group by 1, 2, 3`;

/**
 * CVL-863 D (0581): the workspace's 95th percentile, stored as of the sweep's clock and read for an hour after it. Only
 * it needs every group's week; a sweep inside its hour reads the newest hour of every group and the week of the groups
 * that need theirs (sweepErrorLifecycle). Before 0581 is applied the table is missing and every sweep reads the week.
 */
const P95_TABLE_SQL = `select to_regclass('public.error_lifecycle_p95') is not null as ok`;
const P95_SQL = `select p95 from error_lifecycle_p95 where workspace_id = $1
  and computed_at <= $2::timestamptz and computed_at > $2::timestamptz - interval '1 hour'`;
const SAVE_P95_SQL = `insert into error_lifecycle_p95 (workspace_id, p95, computed_at) values ($1, $2, $3::timestamptz)
  on conflict (workspace_id) do update set p95 = excluded.p95, computed_at = excluded.computed_at`;

/** Events since each issue was set aside ($2 fingerprints, $3 times), counted like the buckets. */
const SINCE_SQL = `with ${GROUPS}, s as (select * from unnest($2::text[], $3::timestamptz[]) as s(fp, since))
select s.fp as fingerprint, count(*)::int as n
from s
join grp gr on gr.into_fp = s.fp
join events_v2 e on e.workspace_id = $1 and e.issue_fingerprint = gr.fingerprint and not e.is_internal
  and e.occurred_at > s.since and e.received_at > s.since - interval '5 minutes'
group by s.fp`;

interface IssueRow {
  fingerprint: string;
  status: string;
  substatus: string | null;
  owner: ErrorOwner;
  kind: ErrorKind;
  first_seen: Date | string;
  forecast: unknown;
  snooze_until: Date | string | null;
  snooze_condition: unknown;
  /** Until-a-condition only: when it was set aside — its latest state row into `ignored`. */
  set_aside_at: Date | string | null;
}

type Hours = Map<number, number>;

/** Each counted group's events by whole hours before `now`, and which groups were first seen within the last 24 h. */
export async function hourlyBuckets(
  driver: PgDriver,
  workspaceId: string,
  now: Date,
  hours: number,
  groups: string[] | null = null,
  sql: string = BUCKETS_SQL,
): Promise<{ byGroup: Map<string, Hours>; young: Set<string> }> {
  const rows = await driver.query<{ fingerprint: string; first_seen: Date | string; h: number; n: number }>(
    sql,
    [workspaceId, now.toISOString(), hours, groups],
  );
  const byGroup = new Map<string, Hours>();
  const young = new Set<string>();
  for (const r of rows) {
    const m = byGroup.get(r.fingerprint) ?? new Map<number, number>();
    m.set(r.h, (m.get(r.h) ?? 0) + r.n);
    byGroup.set(r.fingerprint, m);
    if (now.getTime() - new Date(r.first_seen).getTime() < MAX_NEW_ESCALATION_AGE_HOURS * HOUR_MS) young.add(r.fingerprint);
  }
  return { byGroup, young };
}

/** Store forecasts, `{fingerprint: StoredForecast}`, in one statement. */
async function saveForecasts(driver: PgDriver, workspaceId: string, forecasts: Record<string, StoredForecast>): Promise<void> {
  await driver.exec(
    `update issue_groups g set forecast = f.value
       from jsonb_each($2::jsonb) f
      where g.workspace_id = $1 and g.fingerprint = f.key`,
    [workspaceId, JSON.stringify(forecasts)],
  );
}

/** `count` hours ending `from` hours before now, oldest → newest. */
const history = (hours: Hours | undefined, from: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => hours?.get(from + count - 1 - i) ?? 0);

const sumBelow = (hours: Hours | undefined, below: number): number => {
  let n = 0;
  for (const [h, c] of hours ?? []) if (h < below) n += c;
  return n;
};

/**
 * The set-aside condition, read defensively — it is jsonb an owner route wrote. `until` is the
 * `snooze_until` column, or the condition's own `until`; `events` must be a positive whole number.
 */
function conditionOf(row: IssueRow): { events: number | null; until: number | null } {
  const c = row.snooze_condition !== null && typeof row.snooze_condition === 'object' && !Array.isArray(row.snooze_condition)
    ? (row.snooze_condition as Record<string, unknown>)
    : {};
  const events = typeof c.events === 'number' && Number.isInteger(c.events) && c.events > 0 ? c.events : null;
  const rawUntil = row.snooze_until ?? (typeof c.until === 'string' ? c.until : null);
  const until = rawUntil === null ? NaN : new Date(rawUntil).getTime();
  return { events, until: Number.isNaN(until) ? null : until };
}

/**
 * The ceiling in force: the stored forecast while it is fresh, else one made now from the week before
 * the last hour — so a spike is never measured against a forecast that already contains it — and
 * returned as `made`, for the sweep to SAVE. Sentry saves a missing forecast with its 14-day TTL
 * (escalating_group_forecast.py `fetch` → `generate_and_save_missing_forecasts`). Made afresh every
 * sweep instead, a spike would enter the history an hour later, lift the ceiling to 10x itself, and
 * the issue would "fall back" while still firing at the same rate. Its `computedAt` is where its
 * history ends, the start of its day 0.
 */
function forecastFor(row: IssueRow, hours: Hours | undefined, now: Date): { threshold: number; basis: string | null; made: StoredForecast | null } {
  const stored = thresholdInForce(row.forecast, now);
  if (stored !== null) {
    const basis = (row.forecast as Record<string, unknown>).basis;
    return { threshold: stored, basis: typeof basis === 'string' ? basis : null, made: null };
  }
  const start = new Date(now.getTime() - HOUR_MS);
  const f = issueForecast({ hours: history(hours, 1, BUCKETS_PER_GROUP) }, start);
  return { threshold: f.threshold, basis: f.basis, made: { ...f, computedAt: start.toISOString() } };
}

function detailFor(step: LifecycleStep, f: IssueFacts, basis: string | null): Record<string, unknown> {
  const reason = step.reason;
  if (reason === 'after_days') return { reason, afterDays: TRANSITION_AFTER_DAYS };
  if (reason === 'until_condition') {
    const c = f.condition!;
    return { reason, eventsSince: c.eventsSince, events: c.events, until: c.until === null ? null : new Date(c.until).toISOString() };
  }
  return f.threshold === null
    ? { reason, last24h: f.last24h, ageHours: f.ageHours, workspaceP95PerHour: f.workspaceP95PerHour }
    : { reason, lastHour: f.lastHour, threshold: f.threshold, basis };
}

/** One transition and its state row, in one transaction — or nothing, if the row moved under us. */
async function applyStep(driver: PgDriver, workspaceId: string, row: IssueRow, to: string, at: string, detail: Record<string, unknown>): Promise<boolean> {
  return driver.transaction(async (tx) => {
    const moved = await tx.query(
      `UPDATE issue_groups SET status = $3, substatus = NULL, snooze_until = NULL, snooze_condition = NULL
        WHERE workspace_id = $1 AND fingerprint = $2 AND status = $4 AND substatus IS NOT DISTINCT FROM $5
        RETURNING fingerprint`,
      [workspaceId, row.fingerprint, to, row.status, row.substatus],
    );
    if (moved.length !== 1) return false;
    await tx.exec(
      `INSERT INTO issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
       VALUES ($1, $2, $3, 'system', 'state', $4, $5, $6)`,
      [workspaceId, row.fingerprint, at, row.status, to, JSON.stringify(detail)],
    );
    return true;
  });
}

/** How many unconfirmed files one sweep fetches — least recently checked first; the rest wait for the next sweep. */
const FILE_CHECKS_PER_SWEEP = 10;
/**
 * Review of #1814, finding 1: one workspace's whole file check, and one file's, take at most this long — a slow or
 * silent host (a tarpit, wildcard subdomains past the per-host limit) cannot stall the sweep for every workspace.
 */
const FILE_CHECK_BUDGET_MS = 15_000;
const FILE_CHECK_ROW_MS = 6_000;
/** Finding 2: a file with no answer waits this long, twice as long after each later try; after so many tries it is final. */
const FILE_CHECK_WAIT_MINUTES = 5;
const FILE_CHECK_TRIES = 5;

/**
 * Review of #1814 round 2, finding 3: one watch-sweep run's file checks, across every workspace, take at most this long
 * (scripts/watch-sweep.ts passes it as `signal`), and the run starts one workspace later each tick (`rotate`), so no
 * workspace's files are always the ones the deadline cuts.
 */
export const FILE_CHECK_RUN_MS = 75_000;
const TICK_MS = 5 * 60_000;
export function rotate<T>(list: readonly T[], now: number): T[] {
  if (list.length === 0) return [];
  const start = Math.floor(now / TICK_MS) % list.length;
  return [...list.slice(start), ...list.slice(0, start)];
}

/** The file check's fetches; `fileLoads` is the third-party checker (the process's own, unless a test brings one). */
export type FileCheckDeps = SourceMapFetchDeps & { fileLoads?: FileLoads; fileCheckBudgetMs?: number; fileCheckRowMs?: number };

/**
 * 2026-10-16 — a file on the site that failed to load for a visitor waits as `unknown` /
 * `resource_unconfirmed` (error-owner.ts rule 8), because a blocker or a bot dropping media fails it
 * the same way as a broken file. Here the file itself is fetched once: a 4xx/5xx is `yours`; one that
 * loads is set aside as the visitor's network; no answer leaves it for the next sweep. Placed by the
 * check, not the owner, so `owner_source` stays `rule`, and an owner's own answer is never overwritten.
 * CVL-620 (2026-10-30): a file on another host waits the same way and is fetched behind public-host-only
 * guards (`fileLoads`); one that loads is the visitor's network too, and a 404/410 is a broken link on that
 * host, `unknown`/`resource_missing` — never network, and placed as before (Jev may).
 * Review of #1814: the workspace's check has a budget and each file a cap; each no-answer is counted
 * (`file_checks`, 0522) and waits longer, least recently checked first (else first seen: a stream of new files never
 * keeps an older one waiting); our own per-host limit is not a try ('throttled'); a refusal, or 5 no-answers, is final
 * (`resource_unanswered`, Jev may place it). A file the requeue took from Jev (error-file-requeue.ts) gets Jev's
 * owner back when the check says missing or is final: Jev never asks about it again.
 */
async function checkUnconfirmedFiles(driver: PgDriver, workspaceId: string, at: string, deps: FileCheckDeps): Promise<void> {
  const rows = await driver.query<{ fingerprint: string; title: string; status: string; file_checks: number; site_url: string | null }>(
    `select g.fingerprint, g.title, g.status, g.file_checks, w.site_url
       from issue_groups g join workspaces w on w.id = g.workspace_id
      where g.workspace_id = $1 and g.owner = 'unknown' and g.owner_reason = 'resource_unconfirmed'
        and g.owner_source = 'rule' and g.merged_into is null
        and (g.file_checked_at is null or g.file_checked_at
             <= $2::timestamptz - interval '1 minute' * (${FILE_CHECK_WAIT_MINUTES} * power(2, greatest(g.file_checks - 1, 0))))
      order by coalesce(g.file_checked_at, g.first_seen) asc, g.fingerprint
      limit ${FILE_CHECKS_PER_SWEEP}`,
    [workspaceId, at],
  );
  const budget = AbortSignal.any([AbortSignal.timeout(deps.fileCheckBudgetMs ?? FILE_CHECK_BUDGET_MS), ...(deps.signal ? [deps.signal] : [])]);
  for (const r of rows) {
    if (budget.aborted) break;
    try {
      const siteHosts = siteHostsFor(r.site_url);
      const own = siteHosts.includes(hostOf(r.title) ?? '');
      const rowDeps = { ...deps, signal: AbortSignal.any([budget, AbortSignal.timeout(deps.fileCheckRowMs ?? FILE_CHECK_ROW_MS)]) };
      const found = own ? await siteFileLoads(r.title, siteHosts, rowDeps) : await (deps.fileLoads ?? fileLoads)(r.title, rowDeps);
      // Cut by the workspace's budget (or the run's deadline), not its own cap: not a try, and the rest wait.
      if (found === null && budget.aborted) break;
      // Held back by our own per-host limit: nothing was asked, so not a try either.
      if (found === 'throttled') continue;
      const tries = found === null ? r.file_checks + 1 : r.file_checks;
      if (found === null && tries < FILE_CHECK_TRIES) {
        await driver.exec(
          `UPDATE issue_groups SET file_checks = $3, file_checked_at = $4
            WHERE workspace_id = $1 AND fingerprint = $2 AND owner = 'unknown' AND owner_reason = 'resource_unconfirmed'`,
          [workspaceId, r.fingerprint, tries, at],
        );
        continue;
      }
      const decided = found === 'loads' ? ['network', 'resource_loads'] : own && found === 'missing' ? ['yours', 'resource_confirmed'] : null;
      const jev = decided ? undefined : await jevBeforeRequeue(driver, workspaceId, r.fingerprint);
      const [owner, reason, source] = decided ? [...decided, 'rule']
        : jev ? [jev.owner, jev.reason, 'jev']
          : ['unknown', found === 'missing' ? 'resource_missing' : 'resource_unanswered', 'rule'];
      const setAside = owner === 'network' && r.status !== 'ignored' && r.status !== 'resolved';
      await driver.transaction(async (tx) => {
        const moved = await tx.query(
          `UPDATE issue_groups SET owner = $3, owner_reason = $4, owner_source = $6, file_checks = $7, file_checked_at = $8
                  ${setAside ? `, status = 'ignored', substatus = 'forever'` : ''}
            WHERE workspace_id = $1 AND fingerprint = $2 AND owner = 'unknown' AND owner_reason = 'resource_unconfirmed'
              AND status = $5
            RETURNING fingerprint`,
          [workspaceId, r.fingerprint, owner, reason, r.status, source, tries, at],
        );
        if (moved.length !== 1) return;
        const activity = `INSERT INTO issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
                          VALUES ($1, $2, $3, 'system', $4, $5, $6, $7)`;
        // A third-party file that answers 404/410, or never answers, stays `unknown`: its reason moves, its owner does not.
        if (owner !== 'unknown') await tx.exec(activity, [workspaceId, r.fingerprint, at, 'owner', 'unknown', owner, JSON.stringify(jev ? { reason, restored: true } : { reason })]);
        if (setAside) await tx.exec(activity, [workspaceId, r.fingerprint, at, 'state', r.status, 'ignored', JSON.stringify({ substatus: 'forever', reason })]);
      });
    } catch (error) {
      console.error(`error file check: ${workspaceId} ${r.fingerprint} failed:`, (error as Error).message);
    }
  }
}

/** The owner Jev had given a file before `requeueFileLoads` handed it to the check (its owner activity row), if any. */
async function jevBeforeRequeue(driver: PgDriver, workspaceId: string, fingerprint: string): Promise<{ owner: string; reason: string } | undefined> {
  const [row] = await driver.query<{ owner: string; reason: string | null }>(
    `SELECT from_value AS owner, detail->>'from_reason' AS reason FROM issue_activity
      WHERE workspace_id = $1 AND fingerprint = $2 AND kind = 'owner'
        AND detail->>'requeued' = 'files' AND detail->>'from_source' = 'jev'
      ORDER BY at DESC LIMIT 1`,
    [workspaceId, fingerprint],
  );
  return row ? { owner: row.owner, reason: row.reason ?? 'jev' } : undefined;
}

/**
 * Each group's hours and the workspace p95 (CVL-863 D, 0581). With a stored p95 under an hour old: the newest hour of
 * every group, and the week only of a group that reads more than its last hour, one under 24 hours old (the new-issue
 * rule's last24h, so it stays exact) or one with no forecast in force (forecastFor makes it from the week). Otherwise
 * every group's week, as before, and the p95 worked out from it is stored.
 */
async function bucketsAndP95(driver: PgDriver, workspaceId: string, now: Date, rows: IssueRow[]): Promise<{ buckets: Map<string, Hours>; p95: number }> {
  const table = (await driver.query<{ ok: boolean }>(P95_TABLE_SQL))[0]?.ok === true;
  const [stored] = table ? await driver.query<{ p95: number }>(P95_SQL, [workspaceId, now.toISOString()]) : [];
  if (stored) {
    const deep = rows.filter((r) => (now.getTime() - new Date(r.first_seen).getTime()) / HOUR_MS < MAX_NEW_ESCALATION_AGE_HOURS
      || (r.substatus !== 'until_condition' && thresholdInForce(r.forecast, now) === null)).map((r) => r.fingerprint);
    const { byGroup } = await hourlyBuckets(driver, workspaceId, now, 1);
    if (deep.length > 0) for (const [fp, hours] of (await hourlyBuckets(driver, workspaceId, now, BUCKETS_PER_GROUP + 1, deep)).byGroup) byGroup.set(fp, hours);
    return { buckets: byGroup, p95: Number(stored.p95) };
  }
  // One more hour than a week: the last hour, plus the week before it for a forecast made on the spot.
  const { byGroup: buckets, young } = await hourlyBuckets(driver, workspaceId, now, BUCKETS_PER_GROUP + 1);
  // The p95 population leaves out every group first seen within the last 24 h (controller ruling,
  // fix round 1): a new issue measured against its own hours can never be above them in a quiet
  // workspace.
  const lastWeek: number[] = [];
  for (const [fingerprint, hours] of buckets) {
    if (young.has(fingerprint)) continue;
    for (const [h, n] of hours) if (h < BUCKETS_PER_GROUP) lastWeek.push(n);
  }
  const p95 = workspaceP95PerHour(lastWeek);
  if (table) await driver.exec(SAVE_P95_SQL, [workspaceId, p95, now.toISOString()]);
  return { buckets, p95 };
}

/** Move every issue that is due to move, and return each move (spec §7.1–7.2, Ruling R5). */
export async function sweepErrorLifecycle(driver: PgDriver, workspaceId: string, now: Date, deps: FileCheckDeps = {}): Promise<StateChange[]> {
  // The file check runs first, so an issue it sets aside is not also moved below.
  await checkUnconfirmedFiles(driver, workspaceId, now.toISOString(), deps);
  // CVL-779 item 1: the loads it placed network join one per host and file type (error-join.ts), behind its switch.
  if (await isFlagOn(driver, JOIN_NETWORK_LOADS_FLAG)) await joinNetworkLoads(driver, workspaceId, now.toISOString(), { signal: deps.signal });
  // The fix verdict reads first (§7.3–7.4); an issue it closes is not also moved by escalation below.
  const closes = await fixCloses(driver, workspaceId, now);
  const closing = new Set(closes.map((c) => c.reading.fingerprint));
  const rows = (await driver.query<IssueRow>(
    `select g.fingerprint, g.status, g.substatus, g.owner, g.kind, g.first_seen, g.forecast, g.snooze_until,
       g.snooze_condition,
       case when g.substatus = 'until_condition' then (select max(a.at) from issue_activity a
         where a.workspace_id = $1 and a.fingerprint = g.fingerprint and a.kind = 'state' and a.to_value = 'ignored')
       end as set_aside_at
     from issue_groups g
     where g.workspace_id = $1 and ${SWEPT} and ${UNMERGED}
     order by g.fingerprint`,
    [workspaceId],
  )).filter((r) => !closing.has(r.fingerprint));
  if (rows.length === 0 && closes.length === 0) return [];

  const { buckets, p95 } = await bucketsAndP95(driver, workspaceId, now, rows);

  const counted = rows.filter((r) => r.set_aside_at !== null && conditionOf(r).events !== null);
  const since = new Map<string, number>();
  if (counted.length > 0) {
    const sinceRows = await driver.query<{ fingerprint: string; n: number }>(SINCE_SQL, [
      workspaceId,
      counted.map((r) => r.fingerprint),
      counted.map((r) => new Date(r.set_aside_at!).toISOString()),
    ]);
    for (const r of sinceRows) since.set(r.fingerprint, r.n);
  }

  const decided: Array<{ row: IssueRow; step: LifecycleStep; detail: Record<string, unknown> }> = [];
  const made: Record<string, StoredForecast> = {};
  for (const row of rows) {
    const hours = buckets.get(row.fingerprint);
    const ageHours = (now.getTime() - new Date(row.first_seen).getTime()) / HOUR_MS;
    // Under a day old the new-issue rule decides; until-a-condition reads no forecast at all.
    const forecast = ageHours >= MAX_NEW_ESCALATION_AGE_HOURS && row.substatus !== 'until_condition'
      ? forecastFor(row, hours, now)
      : null;
    if (forecast?.made) made[row.fingerprint] = forecast.made;
    const facts: IssueFacts = {
      status: row.status,
      substatus: row.substatus,
      setAsideOwner: isSetAside(row.owner),
      ageHours,
      lastHour: hours?.get(0) ?? 0,
      last24h: sumBelow(hours, MAX_NEW_ESCALATION_AGE_HOURS),
      threshold: forecast?.threshold ?? null,
      workspaceP95PerHour: p95,
      condition: row.substatus === 'until_condition'
        ? { ...conditionOf(row), eventsSince: since.get(row.fingerprint) ?? 0 }
        : null,
      now,
    };
    const step = nextLifecycleStep(facts);
    if (step !== null) decided.push({ row, step, detail: detailFor(step, facts, forecast?.basis ?? null) });
  }

  // Saved BEFORE any step commits: if this throws, the sweep rejects with nothing moved, so no
  // committed change can go unreported.
  if (Object.keys(made).length > 0) await saveForecasts(driver, workspaceId, made);

  // EACH STEP IN ITS OWN TRY (Ruling R5). Every step commits on its own, so one that throws must not
  // take the changes already committed with it — story 13 would never notify them — nor stop the
  // issues after it.
  const at = now.toISOString();
  const changes: StateChange[] = [];
  for (const close of closes) {
    try {
      const change = await applyFixClose(driver, workspaceId, close, at);
      if (change !== null) changes.push(change);
    } catch (error) {
      console.error(`error verdict: ${workspaceId} ${close.reading.fingerprint} failed:`, (error as Error).message);
    }
  }
  for (const { row, step, detail } of decided) {
    try {
      if (await applyStep(driver, workspaceId, row, step.to, at, detail)) {
        changes.push({ fingerprint: row.fingerprint, from: row.status, to: step.to, owner: row.owner, kind: row.kind, at });
      }
    } catch (error) {
      console.error(`error lifecycle: ${workspaceId} ${row.fingerprint} failed:`, (error as Error).message);
    }
  }
  return changes;
}

/**
 * The weekly forecast (escalating/forecasts.py `generate_and_save_forecasts`): every open issue's 14
 * daily ceilings from its last 7 days, stored as `{threshold, computedAt, basis, ceilings}`. Returns
 * how many issues it wrote.
 */
export async function forecastErrors(driver: PgDriver, workspaceId: string, now: Date): Promise<number> {
  const rows = await driver.query<{ fingerprint: string }>(
    `select g.fingerprint from issue_groups g where g.workspace_id = $1 and ${OPEN} and ${UNMERGED}`,
    [workspaceId],
  );
  if (rows.length === 0) return 0;
  // CVL-1047: from the hourly rollup (ROLLUP_BUCKETS_SQL). The sweep's reads stay on BUCKETS_SQL.
  const { byGroup } = await hourlyBuckets(driver, workspaceId, now, BUCKETS_PER_GROUP, null, ROLLUP_BUCKETS_SQL);
  const computedAt = now.toISOString();
  const forecasts: Record<string, StoredForecast> = {};
  for (const { fingerprint } of rows) {
    const f = issueForecast({ hours: history(byGroup.get(fingerprint), 0, BUCKETS_PER_GROUP) }, now);
    forecasts[fingerprint] = { threshold: f.threshold, computedAt, basis: f.basis, ceilings: f.ceilings };
  }
  await saveForecasts(driver, workspaceId, forecasts);
  return rows.length;
}
