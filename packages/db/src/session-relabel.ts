/**
 * RELABEL ALL HISTORY (docs/EPIC-attribution-module.md, CVL-340 Story 4).
 *
 * Recomputes, for every session of a workspace, from the raw inputs already stored on its events:
 * - is_visit (Q1: any event off the background list),
 * - entry_channel_detail / entry_platform / entry_referring_domain (channel-rules.ts, the session's
 *   first pageview — the only event old tags put inputs on),
 * - entry_channel + entry_inherited: the tag-era code with the 90-day last-non-direct carry-over
 *   re-derived in visitor order (Q3),
 * and rewrites events_v2.channel_type (column + properties) to the session's entry_channel wherever it
 * differs. A session with no pageview keeps its channel: there is nothing to label it from.
 *
 * Idempotent: a second run computes the same values and writes nothing. Writes go in batches of at
 * most `batchSize` sessions with `sleepMs` between them (prod backfill rule: 02:00–04:00 UTC, ≤1k,
 * 200 ms — the window and the lock are the script's job, scripts/relabel-sessions.ts).
 *
 * [removed when published: a note that named a real site or a private business detail]
 * organic shopping, a page of visitors at a time (the carry-over is per visitor, so a page is exact), and writes only
 *  (a) organic_shopping → paid_shopping (Shopify's feed tag with a Google ad click, channel-rules.ts) and
 *  (b) a carried-over visit whose channel moves organic_search → paid, carried from an (a) session; its channel only.
 * Every other difference (the visit flag, other rule drift) is counted as `left_out` and not written.
 * `maxChanges` refuses an apply that would write more than the dry run the owner approved; `backup` receives the old
 * values before the first write, and restoreRelabel puts them back.
 */
import type { PgDriver } from './driver';
import { propertiesWithColumns } from './events-store';
import { ANDROID_APP_PLATFORMS, label, LANDING_PARAM_KEYS, toOldChannel } from './channel-rules';
import { visitEventSql } from './sessions-issues';
import { requestRebuild } from './rollup-rebuild';
import { OCCURRED_AT_MAX_BEHIND_MS } from './ingest-caps';

const CARRY_MS = 90 * 86_400_000;

interface SessionIn {
  session_id: string;
  visitor_id: string;
  started_at: string;
  entry_channel: string | null;
  entry_channel_detail: string | null;
  entry_platform: string | null;
  entry_referring_domain: string | null;
  entry_inherited: boolean;
  is_visit: boolean;
  visit_now: boolean;
  event_channels: Array<string | null>;
  pv: Record<string, unknown> | null;
}

/** CVL-949: one changed session's values before the write, what restoreRelabel puts back. */
export interface RelabelBackupRow {
  session_id: string;
  entry_channel: string | null;
  entry_channel_detail: string | null;
  entry_platform: string | null;
  entry_referring_domain: string | null;
  entry_inherited: boolean;
  is_visit: boolean;
  /** The distinct events_v2.channel_type values the session's events had, null included. */
  event_channels: Array<string | null>;
}

interface SessionOut {
  session_id: string;
  entry_channel: string | null;
  entry_channel_detail: string | null;
  entry_platform: string | null;
  entry_referring_domain: string | null;
  entry_inherited: boolean;
  is_visit: boolean;
  /** CVL-949: the session this one carries its channel from, when relabel() carried it; never written. */
  carried_from?: string | null;
}

export interface RelabelOutcome {
  workspace_id: string;
  sessions: number;
  changed_sessions: number;
  rewritten_events: number;
  before: Record<string, number>;
  after: Record<string, number>;
  not_a_visit_before: number;
  not_a_visit_after: number;
  applied: boolean;
  /** CVL-949: sessions a whole relabel would change that the scope does not write. */
  left_out: number;
  /** CVL-949: changed sessions a restore cannot put back exactly (exactRestore): their events get the old session channel. */
  mixed_event_channels: number;
}

const tally = (rows: Array<{ entry_channel: string | null }>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of rows) out[r.entry_channel ?? 'null'] = (out[r.entry_channel ?? 'null'] ?? 0) + 1;
  return out;
};

/** Pure: the new values for one workspace's sessions, given in (visitor, started_at) order. */
export function relabel(sessions: SessionIn[], host: string): SessionOut[] {
  const out: SessionOut[] = [];
  // Per visitor: the most recent session with a REAL non-direct channel, for the carry-over.
  const lastReal = new Map<string, { channel: string; at: number; id: string }>();
  for (const s of sessions) {
    const at = Date.parse(s.started_at);
    let detail = s.entry_channel_detail;
    let platform = s.entry_platform;
    let referring = s.entry_referring_domain;
    let real: string | null = null;
    if (s.pv) {
      const params: Record<string, string> = {};
      for (const k of LANDING_PARAM_KEYS) {
        const v = s.pv[k];
        if (typeof v === 'string' && v) params[k] = v;
      }
      let pageHost = '';
      try {
        pageHost = typeof s.pv.url === 'string' ? new URL(s.pv.url).hostname : '';
      } catch {
        /* no page host */
      }
      const l = label({ referrer: typeof s.pv.referrer === 'string' ? s.pv.referrer : '', params, host: [host, pageHost] });
      detail = l.channel;
      platform = l.platform;
      referring = l.referring_domain || null;
      real = toOldChannel(l.channel);
    } else if (detail) {
      real = toOldChannel(detail as Parameters<typeof toOldChannel>[0]);
    }
    let channel = s.entry_channel;
    let inherited = s.entry_inherited;
    let carriedFrom: string | null = null;
    if (real !== null) {
      const prior = lastReal.get(s.visitor_id);
      if (real === 'direct' && prior && at - prior.at <= CARRY_MS) {
        channel = prior.channel;
        inherited = true;
        carriedFrom = prior.id;
      } else {
        channel = real;
        inherited = false;
      }
      if (real !== 'direct') lastReal.set(s.visitor_id, { channel: real, at, id: s.session_id });
    }
    out.push({
      session_id: s.session_id,
      entry_channel: channel,
      entry_channel_detail: detail,
      entry_platform: platform,
      entry_referring_domain: referring,
      entry_inherited: inherited,
      is_visit: s.visit_now,
      carried_from: carriedFrom,
    });
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * CVL-949: events_v2 is partitioned by received_at, and some old partitions have no (workspace_id, session_id) index, so
 * an unbounded per-session read seq-scans them once per session. Every events_v2 read and write here takes constant
 * bounds from the sessions it touches (bind params, so the planner prunes at plan time). Lossless: ingest clamps an
 * event's occurred_at to within 5 min after and OCCURRED_AT_MAX_BEHIND_MS before its receipt (ingest-caps.ts), so every
 * event lands between a day before the first start and that long (plus a day) after the last event. The scoped read
 * pages a few visitors at a time, so its bounds stay narrow; a whole-workspace run spans the site's history.
 */
const BOUNDS_SQL = (where: string) =>
  `SELECT (min(started_at) - interval '1 day')::text AS lo, (greatest(max(last_at), max(started_at)) + interval '${OCCURRED_AT_MAX_BEHIND_MS / 86_400_000 + 1} days')::text AS hi FROM sessions WHERE ${where}`;
const EV_BOUND = (lo: number) => `AND e.received_at >= $${lo}::timestamptz AND e.received_at < $${lo + 1}::timestamptz`;
async function eventBounds(driver: PgDriver, where: string, params: unknown[]): Promise<[string | null, string | null]> {
  const b = (await driver.query<{ lo: string | null; hi: string | null }>(BOUNDS_SQL(where), params))[0];
  return [b?.lo ?? null, b?.hi ?? null];
}

const SESSIONS_SQL = (byVisitor: boolean) =>
  `SELECT s.session_id, s.visitor_id::text, s.started_at::text, s.entry_channel, s.entry_channel_detail,
          s.entry_platform, s.entry_referring_domain, s.entry_inherited, s.is_visit,
          COALESCE(ev.visit_now, false) AS visit_now, COALESCE(ev.event_channels, '{}') AS event_channels, pv.properties AS pv
     FROM sessions s
     LEFT JOIN LATERAL (
       SELECT bool_or(${visitEventSql('e')}) AS visit_now,
              array_agg(DISTINCT e.channel_type) AS event_channels
         FROM events_v2 e WHERE e.workspace_id = s.workspace_id AND e.session_id = s.session_id ${EV_BOUND(byVisitor ? 3 : 2)}
     ) ev ON true
     LEFT JOIN LATERAL (
       SELECT ${propertiesWithColumns('e')} AS properties FROM events_v2 e
        WHERE e.workspace_id = s.workspace_id AND e.session_id = s.session_id AND e.event_key = 'pageview' ${EV_BOUND(byVisitor ? 3 : 2)}
        ORDER BY e.occurred_at ASC, e.event_id ASC LIMIT 1
     ) pv ON true
    WHERE s.workspace_id = $1${byVisitor ? ' AND s.visitor_id = ANY($2::uuid[])' : ''}
    ORDER BY s.visitor_id, s.started_at, s.session_id`;

/** CVL-949: the visitors a scope reads, a page at a time; (a) needs a session the scope's `visitors` filter finds. */
async function scopedSessions(driver: PgDriver, workspaceId: string, scope: Scope, page: number, onPage?: (p: RelabelPage) => void, applied: string[] = []): Promise<SessionIn[]> {
  const visitors = (await driver.query<{ v: string }>(
    `SELECT DISTINCT visitor_id::text AS v FROM sessions WHERE workspace_id = $1 AND (${SCOPES[scope].visitors} OR session_id = ANY($2::text[])) ORDER BY 1`,
    [workspaceId, applied, ...SCOPES[scope].params],
  )).map((r) => r.v);
  const pages = Math.ceil(visitors.length / page);
  onPage?.({ page: 0, pages, visitors: visitors.length, sessions: 0 });
  const out: SessionIn[] = [];
  for (let i = 0; i < visitors.length; i += page) {
    const slice = visitors.slice(i, i + page);
    const bounds = await eventBounds(driver, 'workspace_id = $1 AND visitor_id = ANY($2::uuid[])', [workspaceId, slice]);
    const rows = await driver.query<SessionIn>(SESSIONS_SQL(true), [workspaceId, slice, ...bounds]);
    for (const r of rows) out.push(r);
    onPage?.({ page: i / page + 1, pages, visitors: Math.min(page, visitors.length - i), sessions: rows.length });
  }
  return out;
}

/** CVL-949: one line of a scoped read's progress, counts only. Page 0 is the visitor read itself. */
export interface RelabelPage { page: number; pages: number; visitors: number; sessions: number }

/**
 * CVL-949: refuse to read unless this connection's statement cap is the one asked for (the SET took through the pooler).
 * pg_settings, so the answer is in ms whatever the unit it was set in.
 */
export async function checkStatementCap(driver: PgDriver, ms: number): Promise<void> {
  const [row] = await driver.query<{ ms: string }>(`SELECT setting AS ms FROM pg_settings WHERE name = 'statement_timeout'`);
  if (Number(row?.ms) !== ms) throw new Error(`statement_timeout is ${row?.ms ?? 'unknown'} ms, not the ${ms} ms asked; nothing read`);
}

const APP_HOSTS = Object.keys(ANDROID_APP_PLATFORMS);
const fromApp = (s: SessionIn): boolean => s.entry_referring_domain !== null && APP_HOSTS.includes(s.entry_referring_domain);

/**
 * What each scope writes. `visitors` (SQL, `params` from $3) finds the visitors to read; `isA` is the change itself;
 * `done` is an (a) session a stopped apply already wrote; `carry` is the channel move a (b) session may take from it.
 */
type Scope = 'product_sync_paid' | 'app_referrer';
const SCOPES: Record<Scope, {
  visitors: string;
  params: unknown[];
  isA: (s: SessionIn, n: SessionOut) => boolean;
  done: (s: SessionIn, n: SessionOut) => boolean;
  carry: (s: SessionIn, n: SessionOut) => boolean;
}> = {
  // CVL-949 (a): the CVL-941 change itself.
  product_sync_paid: {
    visitors: `entry_channel_detail = 'organic_shopping'`,
    params: [],
    isA: (s, n) => s.entry_channel_detail === 'organic_shopping' && n.entry_channel_detail === 'paid_shopping',
    done: (s, n) => s.entry_channel_detail === 'paid_shopping' && n.entry_channel_detail === 'paid_shopping',
    carry: (s, n) => s.entry_channel === 'organic_search' && n.entry_channel === 'paid',
  },
  // CVL-1005: a visit from an Android app (Reddit, Google, Gmail) stored as Referral gets its platform's channel.
  app_referrer: {
    visitors: `entry_referring_domain = ANY($3::text[])`,
    params: [APP_HOSTS],
    isA: (s, n) => fromApp(s) && s.entry_channel_detail === 'referral' && n.entry_channel_detail !== 'referral',
    done: (s, n) => fromApp(s) && s.entry_channel_detail !== 'referral' && s.entry_channel_detail === n.entry_channel_detail,
    carry: (s, n) => s.entry_channel === 'referral' && n.entry_channel !== 'referral',
  },
};

/**
 * CVL-949: what a scope writes of one changed session, or null when it is left out. (b) carries
 * only from a session (a) changes (`aIds`): a carry from other drift is left out, as that drift is.
 */
function inScope(scope: Scope, s: SessionIn, n: SessionOut, aIds: Set<string>): SessionOut | null {
  if (aIds.has(n.session_id)) return { ...n, is_visit: s.is_visit };
  if (s.entry_inherited && n.entry_inherited && SCOPES[scope].carry(s, n)
      && n.carried_from != null && aIds.has(n.carried_from)) {
    return { ...backupOf(s), entry_channel: n.entry_channel };
  }
  return null;
}

/**
 * CVL-949: a restore puts a session's events back exactly only when they all had one channel. Otherwise (several
 * channels, none, or some null) every event gets the session's old channel: counted as mixed_event_channels by the
 * dry run and as inexact by the restore.
 */
const exactRestore = (ev: Array<string | null>): boolean => ev.length === 1 && ev[0] !== null;

const backupOf = (s: SessionIn): RelabelBackupRow => ({
  session_id: s.session_id,
  entry_channel: s.entry_channel,
  entry_channel_detail: s.entry_channel_detail,
  entry_platform: s.entry_platform,
  entry_referring_domain: s.entry_referring_domain,
  entry_inherited: s.entry_inherited,
  is_visit: s.is_visit,
  event_channels: s.event_channels,
});

/** CVL-994 B6 (owner, "past only, protect edits"): a visit holding a workbench channel edit that is not undone (0615) is
 *  left as it is, its events too; the relabel reaches it again once the edit is undone. */
const NOT_HELD = (sid: string) =>
  `NOT EXISTS (SELECT 1 FROM operator.workbench_edit_active h WHERE h.workspace_id = $1 AND h.session_id = ${sid} AND h.field = 'channel')`;

/** One batch: the sessions, their visit days for the daily tables, and their events' channel. Returns events rewritten. */
async function writeBatch(driver: PgDriver, workspaceId: string, chunk: SessionOut[], eventChannel: (c: SessionOut) => string | null): Promise<number> {
  // CVL-442 S8: the visits' UTC start days (what rollup_daily_paths keys on) are marked for the daily tables
  // in the same statement, so a run that dies after this batch has not lost them (a re-run finds no change).
  await driver.query(
    `WITH u AS (
       UPDATE sessions s SET entry_channel = v.channel, entry_channel_detail = v.detail, entry_platform = v.platform,
              entry_referring_domain = v.referring, entry_inherited = v.inherited, is_visit = v.visit
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::boolean[], $8::boolean[])
              AS v(session_id, channel, detail, platform, referring, inherited, visit)
        WHERE s.workspace_id = $1 AND s.session_id = v.session_id AND ${NOT_HELD('v.session_id')}
       RETURNING s.workspace_id, s.started_at)
     INSERT INTO rollup_daily_dirty (workspace_id, day)
     SELECT DISTINCT workspace_id, (started_at AT TIME ZONE 'UTC')::date FROM u
     ON CONFLICT (workspace_id, day) DO UPDATE SET marked_at = clock_timestamp()`,
    [
      workspaceId,
      chunk.map((c) => c.session_id),
      chunk.map((c) => c.entry_channel),
      chunk.map((c) => c.entry_channel_detail),
      chunk.map((c) => c.entry_platform),
      chunk.map((c) => c.entry_referring_domain),
      chunk.map((c) => c.entry_inherited),
      chunk.map((c) => c.is_visit),
    ],
  );
  const bounds = await eventBounds(driver, 'workspace_id = $1 AND session_id = ANY($2::text[])', [workspaceId, chunk.map((c) => c.session_id)]);
  const evRows = await driver.query<{ n: number }>(
    `WITH upd AS (
       UPDATE events_v2 e SET channel_type = v.channel,
              -- CVL-384 S5: only a row stored before S5 still carries the key; it is kept in step, never added back.
              properties = CASE WHEN e.properties ? 'channel_type' THEN jsonb_set(e.properties, '{channel_type}', to_jsonb(v.channel)) ELSE e.properties END
         FROM unnest($2::text[], $3::text[]) AS v(session_id, channel)
        WHERE e.workspace_id = $1 AND e.session_id = v.session_id AND v.channel IS NOT NULL AND ${NOT_HELD('v.session_id')}
          AND e.channel_type IS DISTINCT FROM v.channel ${EV_BOUND(4)}
       RETURNING 1)
     SELECT count(*)::int AS n FROM upd`,
    [workspaceId, chunk.map((c) => c.session_id), chunk.map(eventChannel), ...bounds],
  );
  return evRows[0]?.n ?? 0;
}

async function writeAll(
  driver: PgDriver,
  workspaceId: string,
  rows: SessionOut[],
  eventChannel: (c: SessionOut) => string | null,
  opts: { batchSize?: number; sleepMs?: number; now?: Date },
): Promise<number> {
  const batchSize = Math.min(opts.batchSize ?? 1000, 1000);
  let rewritten = 0;
  for (let i = 0; i < rows.length; i += batchSize) {
    rewritten += await writeBatch(driver, workspaceId, rows.slice(i, i + batchSize), eventChannel);
    if (opts.sleepMs && i + batchSize < rows.length) await sleep(opts.sleepMs);
  }
  // CVA-6: rolled-up days keep the old channel and visit flag (the writer never re-reads an in-place
  // UPDATE): rebuild the site's event and visit rollups — off-peak only (an --any-hour run leaves it pending).
  if (rows.length > 0) await requestRebuild(driver, workspaceId, { sessions: true, now: opts.now });
  return rewritten;
}

/**
 * CVL-949 forward finish: brings the listed sessions' events to each session's CURRENT entry channel, as writeBatch's
 * events statement would have. For a batch whose sessions statement committed and whose events statement did not (the
 * 20 Nov stop): a rerun no longer sees those sessions as changed, so it never reaches their events. Same batching,
 * bounds and properties key as writeBatch; only rows that differ are written. It asks for no rebuild itself: a rebuild
 * started mid-run would compete with the run's own writes (finishRelabel asks once, at the end).
 */
export async function relabelEvents(
  driver: PgDriver,
  workspaceId: string,
  sessionIds: string[],
  opts: { batchSize?: number; sleepMs?: number } = {},
): Promise<{ workspace_id: string; sessions: number; rewritten_events: number }> {
  const batchSize = Math.min(opts.batchSize ?? 1000, 1000);
  let rewritten = 0;
  for (let i = 0; i < sessionIds.length; i += batchSize) {
    const chunk = sessionIds.slice(i, i + batchSize);
    const bounds = await eventBounds(driver, 'workspace_id = $1 AND session_id = ANY($2::text[])', [workspaceId, chunk]);
    const rows = await driver.query<{ n: number }>(
      `WITH upd AS (
         UPDATE events_v2 e SET channel_type = s.entry_channel,
                properties = CASE WHEN e.properties ? 'channel_type' THEN jsonb_set(e.properties, '{channel_type}', to_jsonb(s.entry_channel)) ELSE e.properties END
           FROM sessions s
          WHERE s.workspace_id = $1 AND s.session_id = ANY($2::text[]) AND s.entry_channel IS NOT NULL
            AND e.workspace_id = $1 AND e.session_id = ANY($2::text[]) AND e.session_id = s.session_id
            AND e.channel_type IS DISTINCT FROM s.entry_channel ${EV_BOUND(3)}
         RETURNING 1)
       SELECT count(*)::int AS n FROM upd`,
      [workspaceId, chunk, ...bounds],
    );
    rewritten += rows[0]?.n ?? 0;
    if (opts.sleepMs && i + batchSize < sessionIds.length) await sleep(opts.sleepMs);
  }
  return { workspace_id: workspaceId, sessions: sessionIds.length, rewritten_events: rewritten };
}

export async function relabelWorkspace(
  driver: PgDriver,
  workspaceId: string,
  opts: {
    apply: boolean;
    batchSize?: number;
    sleepMs?: number;
    now?: Date;
    /** CVL-949: write only the CVL-941 change (see the header); CVL-1005: or only the Android app referrer change. */
    scope?: Scope;
    /** CVL-949: an apply that would write more sessions than this is refused before any write. */
    maxChanges?: number;
    /** CVL-949: receives the changed sessions' old values before the first write; a throw stops the apply. */
    backup?: (rows: RelabelBackupRow[]) => void | Promise<void>;
    /** CVL-949: visitors per read in the scope (default 2,000). */
    visitorPage?: number;
    /** CVL-949: told after the scope's visitor read (page 0) and after each page of sessions. */
    onPage?: (p: RelabelPage) => void;
    /** CVL-949 finish: sessions a stopped apply already wrote; an (a) among them still carries its (b) sessions. */
    applied?: string[];
  },
): Promise<RelabelOutcome> {
  // CVL-582 S17c GATE 6: a dropped (archived) month's sessions have no events left to read, so their visit flag and
  // channel would be rewritten from nothing; and a visit inherits across sessions, so skipping them would not be exact.
  // Refused, naming the months: dry run too, whose before/after would be wrong for the same reason.
  const [reg] = await driver.query<{ ok: boolean }>(`SELECT to_regclass('public.events_archive_months') IS NOT NULL AS ok`);
  const archived = !reg?.ok ? [] : (await driver.query<{ m: string }>(
    `SELECT to_char(month, 'YYYY-MM') m FROM events_archive_months WHERE workspace_id = $1 AND state = 'dropped' ORDER BY month`,
    [workspaceId])).map((r) => r.m);
  if (archived.length > 0) {
    throw new Error(`relabel-sessions: workspace ${workspaceId} has archived months (${archived.join(', ')}); their sessions have no events left to relabel from`);
  }
  const [ws] = await driver.query<{ site_url: string | null }>('SELECT site_url FROM workspaces WHERE id = $1', [workspaceId]);
  let host = '';
  try {
    host = ws?.site_url ? new URL(ws.site_url).hostname : '';
  } catch {
    /* no self-referral check without a parseable site */
  }
  // [removed when published: a note that named a real site or a private business detail]
  // visitors at a time and keeps only its candidates' sessions. A cursor when a whole run outgrows that.
  const sessions = opts.scope
    ? await scopedSessions(driver, workspaceId, opts.scope, opts.visitorPage ?? 2000, opts.onPage, opts.applied)
    : await driver.query<SessionIn>(SESSIONS_SQL(false), [workspaceId, ...(await eventBounds(driver, 'workspace_id = $1', [workspaceId]))]);
  const next = relabel(sessions, host);
  const byId = new Map(sessions.map((s) => [s.session_id, s]));
  const differs = next.filter((n) => {
    const s = byId.get(n.session_id)!;
    return (
      s.entry_channel !== n.entry_channel || s.entry_channel_detail !== n.entry_channel_detail ||
      s.entry_platform !== n.entry_platform || s.entry_referring_domain !== n.entry_referring_domain ||
      s.entry_inherited !== n.entry_inherited || s.is_visit !== n.is_visit
    );
  });
  const scope = opts.scope;
  const changed = scope
    ? (() => {
        const done = new Set(opts.applied ?? []);
        const aIds = new Set([
          ...differs.filter((n) => SCOPES[scope].isA(byId.get(n.session_id)!, n)).map((n) => n.session_id),
          ...next.filter((n) => done.has(n.session_id) && SCOPES[scope].done(byId.get(n.session_id)!, n)).map((n) => n.session_id),
        ]);
        return differs.map((n) => inScope(scope, byId.get(n.session_id)!, n, aIds)).filter((n): n is SessionOut => n !== null);
      })()
    : differs;
  const changedById = new Map(changed.map((c) => [c.session_id, c]));
  const after = sessions.map((s) => changedById.get(s.session_id) ?? s);
  let rewritten = 0;
  if (opts.apply) {
    if (opts.maxChanges !== undefined && changed.length > opts.maxChanges) {
      throw new Error(`relabel-sessions: ${changed.length} sessions would change, over --max-changes ${opts.maxChanges}; nothing written`);
    }
    if (opts.backup) await opts.backup(changed.map((c) => backupOf(byId.get(c.session_id)!)));
    rewritten = await writeAll(driver, workspaceId, changed, (c) => c.entry_channel, opts);
  }
  return {
    workspace_id: workspaceId,
    sessions: sessions.length,
    changed_sessions: changed.length,
    rewritten_events: rewritten,
    before: tally(sessions),
    after: tally(after),
    not_a_visit_before: sessions.filter((s) => !s.is_visit).length,
    not_a_visit_after: after.filter((n) => !n.is_visit).length,
    applied: opts.apply,
    left_out: differs.length - changed.length,
    mixed_event_channels: changed.filter((c) => !exactRestore(byId.get(c.session_id)!.event_channels)).length,
  };
}

/**
 * CVL-949 forward finish of a stopped apply: the listed sessions (written by it) get their events (relabelEvents), then
 * the scoped apply carries on with them as `applied`. The rollup rebuild is asked exactly once, at the end: by the
 * apply's writeAll when it completes with writes, otherwise here in `finally`, whatever stopped it (no change, the cap,
 * an existing backup file, a statement over the cap mid-write). The stopped run never asked for the batches it wrote.
 */
export async function finishRelabel(
  driver: PgDriver,
  workspaceId: string,
  sessionIds: string[],
  opts: Parameters<typeof relabelWorkspace>[2] & { apply: true; onEvents?: (e: Awaited<ReturnType<typeof relabelEvents>>) => void },
): Promise<{ events: Awaited<ReturnType<typeof relabelEvents>>; relabel: RelabelOutcome }> {
  let asked = false;
  try {
    const events = await relabelEvents(driver, workspaceId, sessionIds, opts);
    opts.onEvents?.(events);
    const relabel = await relabelWorkspace(driver, workspaceId, { ...opts, applied: sessionIds });
    asked = relabel.changed_sessions > 0; // writeAll asked after its last batch
    return { events, relabel };
  } finally {
    if (!asked) await requestRebuild(driver, workspaceId, { sessions: true, now: opts.now });
  }
}

/**
 * CVL-949: puts a backup's old values back (sessions, their visit days, their events' channel) and asks for the
 * rollup rebuild again. An event goes back to its session's one old event channel; any other session (exactRestore:
 * several channels, none, or a null among them; counted as `inexact`) gets the session's old channel on all of them.
 */
export async function restoreRelabel(
  driver: PgDriver,
  workspaceId: string,
  rows: RelabelBackupRow[],
  opts: { batchSize?: number; sleepMs?: number; now?: Date } = {},
): Promise<{ workspace_id: string; sessions: number; rewritten_events: number; inexact: number }> {
  const old = new Map(rows.map((r) => [r.session_id, r]));
  const rewritten = await writeAll(driver, workspaceId, rows, (c) => {
    const ev = old.get(c.session_id)!.event_channels;
    return exactRestore(ev) ? ev[0]! : c.entry_channel;
  }, opts);
  return { workspace_id: workspaceId, sessions: rows.length, rewritten_events: rewritten, inexact: rows.filter((r) => !exactRestore(r.event_channels)).length };
}
