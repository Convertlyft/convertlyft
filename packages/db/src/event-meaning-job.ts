import type { PgDriver } from './driver';
import type { VendorCall, VendorCallFacts } from './vendor-calls';
import {
  MAX_KEY_STORED, TRACKER_EVENT_KEYS, askEventMeaning, keyMayBeSent, meaningReading, meaningSettled, propsSig,
  type AskEventMeaning, type EventMeaning, type MeaningReading, type MeaningStatus, type ScannedKey,
} from './event-meaning';
import { DAY_WINDOW, MEANING_WINDOW_DAYS, meaningZone } from './event-meaning-store';
import { withFirstTouch } from './events-store';

/**
 * THE EVENT MEANING JOB (0328; Page types epic PT26), run by scripts/page-types-cron.ts — see the store's
 * header (event-meaning-store.ts) for what it does. Its own module: the dashboard pools never bundle it.
 */

export const EVENT_MEANING_FEATURE = 'event-meaning';
/** A workspace's keys are read again after this long. */
export const SCAN_EVERY_HOURS = 6;
/** Workspaces read in one pass of the job (every 5 minutes). */
export const SCAN_WORKSPACES_PER_PASS = 5;
/** Keys kept per workspace: the busiest. */
export const MAX_KEYS = 200;
/** Keys asked per workspace per pass; the rest are asked on a later pass. */
export const MAX_ASKS_PER_PASS = 50;
export const MEANING_ASK_CONCURRENCY = 6;
/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 */
export const SCAN_MAX_EVENTS = 1_500_000;
/* [removed when published: a note that named a real site or a private business detail] */
const SCAN_READ_TIMEOUT = '60s';
/**
 * CVA-282: how long a good read keeps the smaller cap its site's failures earned. A good read used to set fail_streak
 * [removed when published: a note that named a real site or a private business detail]
 * site, 1–4 Dec, 13 failures). Now a good read keeps the streak, and only once the last failure is this old does a good
 * read step it down by one: the cap tries one halving larger, at most one failed read a week at the edge.
 */
export const STREAK_HOLD_DAYS = 7;

/**
 * The largest window of whole days, at most `most`, whose events stay under the cap. `byDay[n]` is the events n days
 * ago. Never below one day: a site over the cap in a day is still tried, and backs off if it fails (scanWindowDays).
 */
export function fitWindow(byDay: readonly number[], cap = SCAN_MAX_EVENTS, most = MEANING_WINDOW_DAYS): number {
  let total = 0;
  for (let days = 0; days < most; days += 1) {
    total += byDay[days] ?? 0;
    if (total > cap) return Math.max(days, 1);
  }
  return most;
}

/**
 * The window one site's read fits in, from the rollup, which is one indexed read however busy the site is. Its days
 * are UTC and the read's are the site's report zone's: this sizes a read, it counts nothing the owner sees.
 * CVL-582 / CVA-58: each failed read in a row halves the cap (event_meaning_scans.fail_streak, 0567), so a site the
 * [removed when published: a note that named a real site or a private business detail]
 * 1–7 Nov: one 11-day read, 24 times). A good read keeps the streak (CVA-282, STREAK_HOLD_DAYS).
 */
export async function scanWindowDays(db: Pick<PgDriver, 'query'>, ws: string, opts: { now?: string | null } = {}): Promise<number> {
  const rows = await db.query<{ ago: number; events: number }>(
    `select ((coalesce($2::timestamptz, now()) at time zone 'UTC')::date - day)::int as ago, sum(events)::float8 as events
       from rollup_daily_events
      where workspace_id = $1 and day > (coalesce($2::timestamptz, now()) at time zone 'UTC')::date - $3::int
      group by day`,
    [ws, opts.now ?? null, MEANING_WINDOW_DAYS],
  );
  const byDay: number[] = [];
  for (const r of rows) byDay[r.ago] = r.events;
  const [scan] = await db.query<{ fail_streak: number }>('select fail_streak from event_meaning_scans where workspace_id = $1', [ws]);
  return fitWindow(byDay, SCAN_MAX_EVENTS / 2 ** Math.min(scan?.fail_streak ?? 0, 20));
}

/**
 * The site's denominators over the window, over the SAME population as each event's counts: every visit
 * and every page the site's own events (any key, not internal, not a filtered bot) touched. An event's
 * visits and pages are a subset of these by construction.
 */
export const SITE_TOTALS_SQL = (zone: string) => `select count(distinct e.session_id)::int as visits, count(distinct e.path)::int as pages
       from events_v2 e
      where e.workspace_id = $1 and not e.is_internal and e.event_key <> 'bot_filtered' and ${DAY_WINDOW('e', '$2', '$3', zone)}`;

export async function siteTotals(
  db: Pick<PgDriver, 'query'>,
  ws: string,
  opts: { windowDays?: number; now?: string | null; zone?: string } = {},
): Promise<{ visits: number; pages: number }> {
  const [row] = await db.query<{ visits: number; pages: number }>(
    SITE_TOTALS_SQL(opts.zone ?? (await meaningZone(db, ws))),
    [ws, String(opts.windowDays ?? MEANING_WINDOW_DAYS), opts.now ?? null],
  );
  return { visits: row?.visits ?? 0, pages: row?.pages ?? 0 };
}

/**
 * A site's custom keys over the window, busiest first: counts, pages, property names and visit order.
 * `not e.is_internal and e.event_key <> 'bot_filtered'` are literal so the live-recent partial index applies.
 */
export async function scanKeys(
  db: Pick<PgDriver, 'query'>,
  ws: string,
  opts: { windowDays?: number; now?: string | null; sitePages?: number | null; zone?: string } = {},
): Promise<ScannedKey[]> {
  const windowDays = opts.windowDays ?? MEANING_WINDOW_DAYS;
  const zone = opts.zone ?? (await meaningZone(db, ws));
  const days = String(windowDays);
  const now = opts.now ?? null;
  const rows = await db.query<{ event_key: string; sessions: number; events: number; paths: number; props: string[] | null }>(
    `with ev as (
       select e.event_key, e.session_id, e.path, ${withFirstTouch('e')} as properties -- CVL-442 S3: a flagged row names first_touch
         from events_v2 e
        where e.workspace_id = $1 and not e.is_internal and e.event_key <> 'bot_filtered' and e.event_key <> all($4::text[])
          and length(e.event_key) <= ${MAX_KEY_STORED} and ${DAY_WINDOW('e', '$2', '$3', zone)}
     ), counted as (
       select event_key, count(distinct session_id)::int as sessions, count(*)::int as events, count(distinct path)::int as paths
         from ev group by event_key order by count(*) desc, event_key limit ${MAX_KEYS}
     ), props as (
       select x.event_key, array_agg(distinct k order by k) as props
         from ev x
         join counted c on c.event_key = x.event_key
         cross join lateral jsonb_object_keys(case when jsonb_typeof(x.properties) = 'object' then x.properties else '{}'::jsonb end) k
        group by x.event_key
     )
     select c.event_key, c.sessions, c.events, c.paths, p.props
       from counted c left join props p on p.event_key = c.event_key`,
    [ws, days, now, [...TRACKER_EVENT_KEYS]],
  );
  if (rows.length === 0) return [];
  const keys = rows.map((r) => r.event_key);
  const before = await db.query<{ event_key: string; before: string; sessions: number }>(
    `with f as (
       select e.session_id, e.event_key, min(e.occurred_at) as t
         from events_v2 e
        where e.workspace_id = $1 and not e.is_internal and e.event_key <> 'bot_filtered' and e.session_id is not null
          and e.event_key = any($4::text[]) and ${DAY_WINDOW('e', '$2', '$3', zone)}
        group by 1, 2
     )
     select a.event_key, b.event_key as before, count(*)::int as sessions
       from f a join f b on b.session_id = a.session_id and b.t < a.t
      where a.event_key <> 'form_submit'
      group by 1, 2`,
    [ws, days, now, [...keys, 'form_submit']],
  );
  // In how many of each key's visits ANY other key (of the site's own, or a form sent) came before or after it:
  // the true count a lone answer's why quotes, not the busiest single neighbour's.
  const near = await db.query<{ event_key: string; sessions: number }>(
    `with f as (
       select e.session_id, e.event_key, min(e.occurred_at) as t
         from events_v2 e
        where e.workspace_id = $1 and not e.is_internal and e.event_key <> 'bot_filtered' and e.session_id is not null
          and e.event_key = any($4::text[]) and ${DAY_WINDOW('e', '$2', '$3', zone)}
        group by 1, 2
     )
     select a.event_key, count(distinct a.session_id)::int as sessions
       from f a join f b on b.session_id = a.session_id and b.event_key <> a.event_key and b.t <> a.t
      where a.event_key <> 'form_submit'
      group by 1`,
    [ws, days, now, [...keys, 'form_submit']],
  );
  const nearBy = new Map(near.map((x) => [x.event_key, x.sessions]));
  return rows.map((r) => ({
    eventKey: r.event_key,
    sessions: r.sessions,
    events: r.events,
    paths: r.paths,
    sitePages: opts.sitePages ?? null,
    windowDays,
    propNames: r.props ?? [],
    before: before.filter((b) => b.event_key === r.event_key).map((b) => ({ eventKey: b.before, sessions: b.sessions })),
    // The same measured pairs, read the other way: what came after it (the scan measured it and dropped it).
    next: before.filter((b) => b.before === r.event_key).map((b) => ({ eventKey: b.event_key, sessions: b.sessions })),
    nearVisits: nearBy.get(r.event_key) ?? 0,
  }));
}

export interface MeaningJobDeps {
  ask?: AskEventMeaning;
  recordCall?: (call: VendorCall) => unknown;
  now?: string | null;
}

export interface MeaningJobResult {
  /** Custom keys read. */
  keys: number;
  /** Calls made (failed ones included). */
  asked: number;
  costUsd: number;
  estimated: number;
  needsYou: number;
  notSorted: number;
  confirmed: number;
}

interface Held {
  event_key: string;
  status: MeaningStatus;
  asked_meaning: EventMeaning | null;
  asked_sig: string | null;
}

const UPSERT_SQL = `
  insert into event_meanings as t
    (workspace_id, event_key, status, meaning, candidates, facts, not_sorted_reason, props_sig, facts_meaning, asked_meaning, asked_sig,
     set_by, sessions, events, window_days, read_at)
  select $1::uuid, r.event_key, r.status, r.meaning, r.candidates, coalesce(r.facts, '{}'::jsonb), r.not_sorted_reason, r.props_sig,
         r.facts_meaning, r.asked_meaning, r.asked_sig, 'system', r.sessions, r.events, $2, now()
    from jsonb_to_recordset($3::jsonb) as r(
      event_key text, status text, meaning text, candidates text[], facts jsonb, not_sorted_reason text, props_sig text,
      facts_meaning text, asked_meaning text, asked_sig text, sessions int, events int)
  on conflict (workspace_id, event_key) do update set
    props_sig = excluded.props_sig,
    facts_meaning = excluded.facts_meaning,
    asked_meaning = excluded.asked_meaning,
    asked_sig = excluded.asked_sig,
    sessions = excluded.sessions,
    events = excluded.events,
    window_days = excluded.window_days,
    read_at = excluded.read_at,
    status            = case when t.status = 'confirmed' then t.status            else excluded.status end,
    meaning           = case when t.status = 'confirmed' then t.meaning           else excluded.meaning end,
    candidates        = case when t.status = 'confirmed' then t.candidates        else excluded.candidates end,
    facts             = excluded.facts,
    not_sorted_reason = case when t.status = 'confirmed' then t.not_sorted_reason else excluded.not_sorted_reason end,
    system_reading    = case when t.status = 'confirmed' then jsonb_build_object('status', excluded.status, 'meaning', excluded.meaning,
                          'candidates', to_jsonb(excluded.candidates), 'not_sorted_reason', excluded.not_sorted_reason) else null end,
    updated_at = case
      when t.status <> 'confirmed' and (t.status, t.meaning, t.candidates, t.facts)
        is distinct from (excluded.status, excluded.meaning, excluded.candidates, excluded.facts) then now()
      else t.updated_at end`;

/** The events step for one workspace: read its keys, ask the new or changed ones, write every reading. */
export async function meaningPass(db: PgDriver, ws: string, deps: MeaningJobDeps = {}): Promise<MeaningJobResult> {
  const windowDays = await scanWindowDays(db, ws, { now: deps.now });
  // CVL-469 A10: the site's report zone, once per pass, for every windowed read below.
  const zone = await meaningZone(db, ws);
  // One transaction, so SET LOCAL ends with it: a session SET would stick to a pooled backend (CVA-60).
  const { site, keys } = await db.transaction(async (tx) => {
    await tx.exec(`set local statement_timeout = '${SCAN_READ_TIMEOUT}'`);
    const totals = await siteTotals(tx, ws, { windowDays, now: deps.now, zone });
    return { site: totals, keys: await scanKeys(tx, ws, { windowDays, now: deps.now, sitePages: totals.pages, zone }) };
  });
  const result: MeaningJobResult = { keys: keys.length, asked: 0, costUsd: 0, estimated: 0, needsYou: 0, notSorted: 0, confirmed: 0 };
  const held = new Map((await db.query<Held>(
    'select event_key, status, asked_meaning, asked_sig from event_meanings where workspace_id = $1', [ws],
  )).map((h) => [h.event_key, h]));

  const sigs = new Map(keys.map((k) => [k.eventKey, propsSig(k.eventKey, k.propNames)]));
  const answers = new Map<string, { meaning: EventMeaning | null; sig: string | null }>();
  const toAsk: ScannedKey[] = [];
  for (const k of keys) {
    const was = held.get(k.eventKey);
    const sig = sigs.get(k.eventKey)!;
    // Unchanged since it was answered: the answer stands, even an answer outside the four (no new call).
    if (was?.asked_sig === sig) answers.set(k.eventKey, { meaning: was.asked_meaning, sig });
    // A confirmed key is never asked; what it was asked before is kept as it was, whatever changed since.
    else if (was?.status === 'confirmed') answers.set(k.eventKey, { meaning: was.asked_meaning, sig: was.asked_sig });
    // Not asked this pass: no client, the pass is full, a name with 4+ digits in a row (it can embed data), or
    // a key its measured order already settles (meaningSettled): no answer could change its reading.
    else if (!deps.ask || toAsk.length >= MAX_ASKS_PER_PASS || !keyMayBeSent(k.eventKey) || meaningSettled(k)) {
      answers.set(k.eventKey, { meaning: null, sig: null });
    } else toAsk.push(k);
  }

  const ask = deps.ask;
  if (ask && toAsk.length > 0) {
    let next = 0;
    const worker = async () => {
      while (next < toAsk.length) {
        const k = toAsk[next++]!;
        const calls: VendorCallFacts[] = [];
        let answer: EventMeaning | null = null;
        try {
          answer = await askEventMeaning(ask, k, (c) => calls.push(c));
        } catch (error) {
          console.error(`event meaning: ${ws}: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
        }
        result.asked += 1;
        for (const c of calls) {
          if (typeof c.costUsd === 'number' && Number.isFinite(c.costUsd) && c.costUsd > 0) result.costUsd += c.costUsd;
          // The key is not in the row's meta: it can embed data, and the vendor row needs no name.
          await deps.recordCall?.({ ...c, workspaceId: ws, feature: EVENT_MEANING_FEATURE, billedTo: 'convertlyft', meta: { ...(c.meta ?? {}), sig: sigs.get(k.eventKey)!.slice(0, 16) } });
        }
        // Answered when the vendor replied at all; a call that never got a reply (timeout, transport) is asked again.
        const answered = calls.some((c) => c.status === 'ok');
        answers.set(k.eventKey, { meaning: answer, sig: answered ? sigs.get(k.eventKey)! : null });
      }
    };
    await Promise.all(Array.from({ length: Math.min(MEANING_ASK_CONCURRENCY, toAsk.length) }, worker));
  }

  const readings = new Map<string, MeaningReading>();
  for (const k of keys) {
    const r = meaningReading(k, answers.get(k.eventKey)?.meaning);
    readings.set(k.eventKey, r);
    if (held.get(k.eventKey)?.status === 'confirmed') { result.confirmed += 1; continue; }
    if (r.status === 'estimated') result.estimated += 1;
    else if (r.status === 'needs_you') result.needsYou += 1;
    else result.notSorted += 1;
  }

  await db.transaction(async (tx) => {
    // A key this read no longer finds keeps its row (an owner's word is never dropped), with no events.
    await tx.exec('update event_meanings set sessions = 0, events = 0 where workspace_id = $1 and events <> 0', [ws]);
    if (keys.length > 0) {
      await tx.exec(UPSERT_SQL, [ws, windowDays, JSON.stringify(keys.map((k) => {
        const r = readings.get(k.eventKey)!;
        const a = answers.get(k.eventKey)!;
        return {
          event_key: k.eventKey, status: r.status, meaning: r.meaning, candidates: r.candidates, facts: r.facts,
          not_sorted_reason: r.notSortedReason, props_sig: sigs.get(k.eventKey), facts_meaning: r.factsMeaning,
          asked_meaning: a.meaning, asked_sig: a.sig, sessions: k.sessions, events: k.events,
        };
      }))]);
    }
    await tx.exec(
      `insert into event_meaning_scans (workspace_id, scanned_at, keys, site_visits, site_pages, window_days)
       values ($1, coalesce($2::timestamptz, now()), $3, $4, $5, $6)
       on conflict (workspace_id) do update set scanned_at = excluded.scanned_at, keys = excluded.keys,
         -- CVA-282: failed_at stays (it dates the hold); scanned_at, now later, decides the next turn.
         fail_streak = case when event_meaning_scans.failed_at > excluded.scanned_at - make_interval(days => $7)
                            then event_meaning_scans.fail_streak else greatest(event_meaning_scans.fail_streak - 1, 0) end,
         site_visits = excluded.site_visits, site_pages = excluded.site_pages, window_days = excluded.window_days`,
      [ws, deps.now ?? null, keys.length, site.visits, site.pages, windowDays, STREAK_HOLD_DAYS],
    );
  });
  return result;
}

/**
 * A read that failed, remembered so the site waits its turn (CVL-628): nothing else marked it, so it stayed first in
 * line and was read again every pass. Its last good read, and the dates the owner reads from it, stay as they were.
 * Only a timed-out read raises fail_streak (so the next window is smaller): a model call, a write or a lost connection
 * says nothing about the window's size (Bugs Lead, #2313 review).
 */
async function noteFailedRead(db: Pick<PgDriver, 'exec'>, ws: string, now: string | null | undefined, timedOut: boolean): Promise<void> {
  await db.exec(
    `insert into event_meaning_scans (workspace_id, scanned_at, failed_at, fail_streak) values ($1, null, coalesce($2::timestamptz, now()), $3)
     on conflict (workspace_id) do update set failed_at = excluded.failed_at, fail_streak = event_meaning_scans.fail_streak + $3`,
    [ws, now ?? null, timedOut ? 1 : 0],
  );
}

/** Postgres cancelled the statement for its statement_timeout: SQLSTATE 57014, or its message where no code is kept. */
const timedOut = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === '57014' || /statement timeout/i.test(error instanceof Error ? error.message : String(error));

/** The workspaces due a read: never tried, or last tried SCAN_EVERY_HOURS ago or more; longest waiting first. */
export async function dueWorkspaces(db: Pick<PgDriver, 'query'>, opts: { now?: string | null; limit?: number } = {}): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    `select w.id::text as id
       from workspaces w left join event_meaning_scans s on s.workspace_id = w.id
      where w.ingest_disabled_at is null
        and (greatest(s.scanned_at, s.failed_at) is null
             or greatest(s.scanned_at, s.failed_at) <= coalesce($1::timestamptz, now()) - make_interval(hours => $2))
      order by greatest(s.scanned_at, s.failed_at) nulls first, w.id
      limit $3`,
    [opts.now ?? null, SCAN_EVERY_HOURS, opts.limit ?? SCAN_WORKSPACES_PER_PASS],
  );
  return rows.map((r) => r.id);
}

/** One pass of the job over the due workspaces. One workspace's failure is logged and counted, never the pass's. */
export async function meaningsPass(db: PgDriver, deps: MeaningJobDeps = {}): Promise<MeaningJobResult & { workspaces: number; failed: number }> {
  const out = { workspaces: 0, failed: 0, keys: 0, asked: 0, costUsd: 0, estimated: 0, needsYou: 0, notSorted: 0, confirmed: 0 };
  for (const ws of await dueWorkspaces(db, { now: deps.now })) {
    try {
      const r = await meaningPass(db, ws, deps);
      out.workspaces += 1;
      for (const k of ['keys', 'asked', 'costUsd', 'estimated', 'needsYou', 'notSorted', 'confirmed'] as const) out[k] += r[k];
    } catch (error) {
      out.failed += 1;
      console.error(`event meaning: ${ws}: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
      await noteFailedRead(db, ws, deps.now, timedOut(error)).catch((noted) => console.error(`event meaning: ${ws}: not marked failed: ${String(noted).slice(0, 200)}`));
    }
  }
  return out;
}

