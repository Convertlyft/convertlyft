import type { PgDriver } from './driver';
import {
  EVENT_MEANINGS, meaningWhy, type ChainInputKey, type ChainOrder, type ChainVisit, type EventMeaning, type MeaningStatus,
} from './event-meaning';
import { actorColumns, type PageTypeActor } from './page-types/store';

/**
 * THE EVENT MEANING STORE (0328): the Analytics room's and a connected app's corrections, and the reads
 * the consumers take (Page types epic PT26). The job that writes the readings is event-meaning-job.ts — its
 * own module, so the dashboard pools never bundle the job's tables (cvl-dashboard-0211.test.ts).
 *
 * THE JOB (meaningsPass, from scripts/page-types-cron.ts): a workspace not read for SCAN_EVERY_HOURS has
 * its custom event keys read over the last MEANING_WINDOW_DAYS, or fewer on a site too big to read in time
 * (CVL-628, fitWindow; the scan row stores the window read) (scanKeys: visits, events, pages, property
 * NAMES, what came first in a visit) and each gets a reading. A key is ASKED at most once per name +
 * property-name set (props_sig): an unchanged key asks nothing; a confirmed key is never asked. Every call
 * — failed ones included — is one vendor_calls row under feature `event-meaning`, BILLED TO CONVERTLYFT
 * (0314), never the customer's credits. Without a question to ask (no key), keys stand on their facts.
 *
 * A CONFIRMED KEY IS NEVER OVERWRITTEN by a pass: its system_reading keeps what the pass reads, so "back to
 * the estimate" puts back the current reading. A connected app never overwrites a person's confirmation.
 */

/** The longest window the job reads a site's keys over (and the room says). A busy site's is shorter (fitWindow). */
export const MEANING_WINDOW_DAYS = 30;

/** The window predicate every reader here shares: occurred in the window, received bound for pruning. */
export const WINDOW = (e: string, days: string, now: string) => `
  ${e}.occurred_at >= coalesce(${now}::timestamptz, now()) - (${days} || ' days')::interval
  and ${e}.received_at >= coalesce(${now}::timestamptz, now()) - (${days} || ' days')::interval - interval '5 minutes'
  and ${e}.occurred_at <= coalesce(${now}::timestamptz, now())`;

/** CVL-469 A10: a report zone as an IANA-shaped name, as 0129 and 0323 check it: the only text DAY_WINDOW puts into SQL. */
export const MEANING_ZONE_RE = /^[A-Za-z][A-Za-z0-9_+/-]{1,63}$/;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * one made before), the zone its rooms count days in. Read once per pass: one row, never an events read (CVA-58).
 */
export async function meaningZone(db: Pick<PgDriver, 'query'>, ws: string): Promise<string> {
  const [row] = await db.query<{ zone: string | null }>('select report_timezone as zone from workspaces where id = $1', [ws]);
  return row?.zone && MEANING_ZONE_RE.test(row.zone) ? row.zone : 'UTC';
}

/**
 * The job's window, the one the Analytics card states: WHOLE days of the site's report zone, the last `days` of
 * [removed when published: a note that named a real site or a private business detail]
 * for every site). readScan derives the stated dates from the same zone, so the dates the owner reads are the dates
 * counted. The zone goes in as a literal, as the rooms' statements carry theirs (report-tz-sql.mjs zoned): its bounds
 * stay parameters of the read, so the events_v2 partitions before them are still pruned.
 */
export const DAY_WINDOW = (e: string, days: string, now: string, zone: string) => {
  if (!MEANING_ZONE_RE.test(zone)) throw new Error('DAY_WINDOW: not a time zone name');
  const start = `((((coalesce(${now}::timestamptz, now()) at time zone '${zone}')::date - ((${days})::int - 1))::timestamp) at time zone '${zone}')`;
  return `
  ${e}.occurred_at >= ${start}
  and ${e}.received_at >= ${start} - interval '5 minutes'
  and ${e}.occurred_at <= coalesce(${now}::timestamptz, now())`;
};

// ── the room's and the app's reads ────────────────────────────────────────

export interface ListedMeaning {
  key: string;
  status: MeaningStatus;
  meaning: EventMeaning | null;
  candidates: EventMeaning[] | null;
  notSortedReason: 'not_read_yet' | null;
  /** The why line: measured facts only, in the owner's words. */
  why: string;
  /** Visits and events with it in the last read window (measured). */
  visits: number;
  events: number;
  windowDays: number;
  setBy: 'you' | 'teammate' | 'app' | 'system';
  setByName: string | null;
  /** Set by a teammate: their id (the room names them from its team list). Never in an MCP answer. */
  setByUser: string | null;
}

interface StoredRow {
  event_key: string;
  status: MeaningStatus;
  meaning: EventMeaning | null;
  candidates: EventMeaning[] | null;
  facts: Partial<Record<EventMeaning, string[]>> | null;
  not_sorted_reason: 'not_read_yet' | null;
  sessions: number;
  events: number;
  window_days: number;
  set_by: ListedMeaning['setBy'];
  set_by_user: string | null;
  set_by_label: string | null;
}

const STATUS_ORDER: Record<MeaningStatus, number> = { needs_you: 0, confirmed: 1, estimated: 2, not_sorted: 3 };

function whyOf(r: StoredRow): string {
  const facts = r.facts ?? {};
  const shown = r.status === 'needs_you' ? (r.candidates ?? []) : r.meaning ? [r.meaning] : [];
  return meaningWhy([...new Set(shown.flatMap((m) => facts[m] ?? []))]);
}

/** Every custom key the last read saw, Needs you first, then by visits. */
export async function listMeanings(db: Pick<PgDriver, 'query'>, ws: string): Promise<ListedMeaning[]> {
  const rows = await db.query<StoredRow>(
    `select event_key, status, meaning, candidates, facts, not_sorted_reason, sessions, events, window_days,
            set_by, set_by_user::text as set_by_user, set_by_label
       from event_meanings where workspace_id = $1 and events > 0`,
    [ws],
  );
  return rows
    .map((r): ListedMeaning => ({
      key: r.event_key,
      status: r.status,
      meaning: r.meaning,
      candidates: r.candidates,
      notSortedReason: r.not_sorted_reason,
      why: whyOf(r),
      visits: r.sessions,
      events: r.events,
      windowDays: r.window_days,
      setBy: r.set_by,
      setByName: r.set_by === 'app' ? r.set_by_label : null,
      setByUser: r.set_by === 'teammate' ? r.set_by_user : null,
    }))
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.visits - a.visits || b.events - a.events || (a.key < b.key ? -1 : 1));
}

/** The last read of a site's events: when, over how many days, and the site's own denominators. Null: never read. */
export interface MeaningScan {
  /** When the window ended (ISO). */
  readAt: string;
  windowDays: number;
  /** The days counted, both ends included, in `timeZone` (DAY_WINDOW's own expression). */
  windowFrom: string;
  windowTo: string;
  /** CVL-469 A10: the site's report zone the days are counted in. */
  timeZone: string;
  /** Visits and distinct pages any of the site's own events touched in the window (measured): the denominators. */
  siteVisits: number;
  sitePages: number;
}

export async function readScan(db: Pick<PgDriver, 'query'>, ws: string): Promise<MeaningScan | null> {
  // One row: the zone may come from the table here, as it never sits in an events read.
  const [row] = await db.query<{ read_at: string; window_days: number; window_from: string; window_to: string; time_zone: string; site_visits: number; site_pages: number }>(
    `select to_char(s.scanned_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as read_at, s.window_days,
            to_char((s.scanned_at at time zone z.zone)::date - (s.window_days - 1), 'YYYY-MM-DD') as window_from,
            to_char((s.scanned_at at time zone z.zone)::date, 'YYYY-MM-DD') as window_to,
            z.zone as time_zone, s.site_visits, s.site_pages
       from event_meaning_scans s
      cross join lateral (select coalesce((select w.report_timezone from workspaces w where w.id = s.workspace_id), 'UTC') as zone) z
      where s.workspace_id = $1 and s.scanned_at is not null`,
    [ws],
  );
  return row ? {
    readAt: row.read_at, windowDays: row.window_days, windowFrom: row.window_from, windowTo: row.window_to, timeZone: row.time_zone,
    siteVisits: row.site_visits, sitePages: row.site_pages,
  } : null;
}

/** The settled meanings (Confirmed or Estimated) by key: what the consumers act on. Unsettled keys are absent. */
export async function settledMeanings(db: Pick<PgDriver, 'query'>, ws: string): Promise<Record<string, EventMeaning>> {
  const rows = await db.query<{ event_key: string; meaning: EventMeaning }>(
    `select event_key, meaning from event_meanings where workspace_id = $1 and status in ('confirmed', 'estimated')`,
    [ws],
  );
  return Object.fromEntries(rows.map((r) => [r.event_key, r.meaning]));
}

/**
 * The funnel suggester's input: the keys settled as an intent step or a conversion, counted over ITS
 * window (the suggester's, not the job's), and in how many visits each came before each other.
 */
export async function meaningChainInput(
  db: Pick<PgDriver, 'query'>,
  ws: string,
  window: { windowDays: number; now?: string | null },
): Promise<{ keys: ChainInputKey[]; order: ChainOrder[]; visits: ChainVisit[] }> {
  const settled = await db.query<{ event_key: string; meaning: EventMeaning }>(
    `select event_key, meaning from event_meanings
      where workspace_id = $1 and status in ('confirmed', 'estimated') and meaning in ('conversion', 'intent_step')`,
    [ws],
  );
  if (settled.length === 0) return { keys: [], order: [], visits: [] };
  const keys = settled.map((s) => s.event_key);
  const days = String(window.windowDays);
  const now = window.now ?? null;
  const counts = await db.query<{ event_key: string; sessions: number; events: number }>(
    `select e.event_key, count(distinct e.session_id)::int as sessions, count(*)::int as events
       from events_v2 e
      where e.workspace_id = $1 and e.is_internal = false and e.event_key = any($4::text[]) and ${WINDOW('e', '$2', '$3')}
      group by 1`,
    [ws, days, now, keys],
  );
  const order = await db.query<{ before: string; after: string; sessions: number }>(
    `with f as (
       select e.session_id, e.event_key, min(e.occurred_at) as t
         from events_v2 e
        where e.workspace_id = $1 and e.is_internal = false and e.session_id is not null
          and e.event_key = any($4::text[]) and ${WINDOW('e', '$2', '$3')}
        group by 1, 2
     )
     select b.event_key as before, a.event_key as after, count(*)::int as sessions
       from f a join f b on b.session_id = a.session_id and b.t < a.t
      group by 1, 2`,
    [ws, days, now, keys],
  );
  // Each visit's times per key, for the counts in order (sequentialCounts). Only the site's own keys read as a
  // step, in visits: a handful of rows per visit that took one.
  const visits = await db.query<{ session: string; key: string; times: Array<number | string> }>(
    `select e.session_id as session, e.event_key as key,
            array_agg((extract(epoch from e.occurred_at) * 1000)::float8 order by e.occurred_at) as times
       from events_v2 e
      where e.workspace_id = $1 and e.is_internal = false and e.session_id is not null
        and e.event_key = any($4::text[]) and ${WINDOW('e', '$2', '$3')}
      group by 1, 2`,
    [ws, days, now, keys],
  );
  const by = new Map(counts.map((c) => [c.event_key, c]));
  return {
    visits: visits.map((x) => ({ session: x.session, key: x.key, times: x.times.map(Number) })),
    keys: settled.map((s) => ({ eventKey: s.event_key, meaning: s.meaning, sessions: by.get(s.event_key)?.sessions ?? 0, events: by.get(s.event_key)?.events ?? 0 })),
    order,
  };
}

// ── corrections ─────────────────────────────────────────────────────────

export const MAX_SET_MEANINGS = 50;

interface SetRow {
  event_key: string;
  status: MeaningStatus;
  meaning: EventMeaning | null;
  set_by: string;
  set_by_user: string | null;
  set_by_token: string | null;
  system_reading: { status: MeaningStatus; meaning: EventMeaning | null; candidates: EventMeaning[] | null; not_sorted_reason: string | null } | null;
}

export interface MeaningSetInput {
  keys: readonly string[];
  /** One of the 4; null puts the keys back to the estimate. */
  meaning: EventMeaning | null;
  actor: PageTypeActor;
}

export interface MeaningSetPlan {
  changes: string[];
  /** Kept as they are: a person confirmed them and the writer is an app. */
  kept: string[];
  /** Already exactly so. */
  unchanged: string[];
  missing: string[];
  rows: SetRow[];
}

async function plan(db: Pick<PgDriver, 'query'>, ws: string, input: MeaningSetInput): Promise<MeaningSetPlan> {
  const keys = [...new Set(input.keys)];
  const rows = await db.query<SetRow>(
    `select event_key, status, meaning, set_by, set_by_user::text as set_by_user, set_by_token::text as set_by_token, system_reading
       from event_meanings where workspace_id = $1 and event_key = any($2::text[])`,
    [ws, keys],
  );
  const by = new Map(rows.map((r) => [r.event_key, r]));
  const [setBy, user, token] = actorColumns(input.actor);
  const out: MeaningSetPlan = { changes: [], kept: [], unchanged: [], missing: [], rows: [] };
  for (const key of keys) {
    const r = by.get(key);
    if (!r) { out.missing.push(key); continue; }
    const personHeld = r.status === 'confirmed' && (r.set_by === 'you' || r.set_by === 'teammate');
    if (input.actor.kind === 'app' && personHeld) { out.kept.push(key); continue; }
    const already = input.meaning === null
      ? r.status !== 'confirmed'
      : r.status === 'confirmed' && r.meaning === input.meaning && r.set_by === setBy && r.set_by_user === user && r.set_by_token === token;
    if (already) { out.unchanged.push(key); continue; }
    out.changes.push(key);
    out.rows.push(r);
  }
  return out;
}

/** What a set would do, changing nothing. */
export async function previewSetMeaning(db: Pick<PgDriver, 'query'>, ws: string, input: MeaningSetInput): Promise<Omit<MeaningSetPlan, 'rows'>> {
  const { rows: _rows, ...rest } = await plan(db, ws, input);
  return rest;
}

export interface MeaningSetResult {
  changed: string[];
  kept: string[];
  unchanged: string[];
  missing: string[];
  /** What each changed key was: the room's and the app's Undo. */
  was: Array<{ key: string; status: MeaningStatus; meaning: EventMeaning | null }>;
}

/** The owner's (or a connected app's) word on what events mean; meaning null puts them back to the estimate. */
export async function setMeaning(db: PgDriver, ws: string, input: MeaningSetInput): Promise<MeaningSetResult> {
  if (input.meaning !== null && !(EVENT_MEANINGS as readonly string[]).includes(input.meaning)) throw new Error(`unknown event meaning ${input.meaning}`);
  return db.transaction(async (tx) => {
    const p = await plan(tx, ws, input);
    const [setBy, user, token, label] = actorColumns(input.actor);
    for (const r of p.rows) {
      if (input.meaning === null) {
        const s = r.system_reading ?? { status: 'not_sorted' as const, meaning: null, candidates: null, not_sorted_reason: 'not_read_yet' };
        await tx.exec(
          `update event_meanings set status = $3, meaning = $4, candidates = $5::text[], not_sorted_reason = $6, system_reading = null,
                  set_by = 'system', set_by_user = null, set_by_token = null, set_by_label = null, confirmed_at = null, updated_at = now()
            where workspace_id = $1 and event_key = $2`,
          [ws, r.event_key, s.status, s.meaning, s.candidates, s.not_sorted_reason],
        );
      } else {
        await tx.exec(
          `update event_meanings set
              system_reading = case when status = 'confirmed' then system_reading
                                    else jsonb_build_object('status', status, 'meaning', meaning, 'candidates', to_jsonb(candidates),
                                                            'not_sorted_reason', not_sorted_reason) end,
              status = 'confirmed', meaning = $3, candidates = null, not_sorted_reason = null,
              set_by = $4, set_by_user = $5::uuid, set_by_token = $6::uuid, set_by_label = $7, confirmed_at = now(), updated_at = now()
            where workspace_id = $1 and event_key = $2`,
          [ws, r.event_key, input.meaning, setBy, user, token, label],
        );
      }
    }
    return {
      changed: p.changes, kept: p.kept, unchanged: p.unchanged, missing: p.missing,
      was: p.rows.map((r) => ({ key: r.event_key, status: r.status, meaning: r.meaning })),
    };
  });
}
