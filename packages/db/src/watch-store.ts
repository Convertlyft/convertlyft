/**
 * WHAT THE SWEEP READS, AND WHAT IT REMEMBERS (§8).
 *
 * The rules themselves are pure (`watch-rules.ts`) so the whole of what this
 * product considers alarming can be tested without a database. This file is the
 * two halves that cannot be: gathering the numbers, and remembering what has
 * already been said.
 *
 * IT READS ROLLUPS AND SUMMARIES, NEVER RAW EVENTS AT WIDTH. A sweep that runs
 * every couple of minutes cannot scan a partitioned events table — that is the
 * same reasoning `explore-query.ts` gives for its allowlist, and it matters more
 * here because this one runs unattended.
 */
import type { PgDriver } from './driver';
import type { Trip, TripKind, WatchInput } from './watch-rules';
import { countedFormSigsSql } from './page-types/form-store';
import { deadRows } from './behavior';
import { BOTS_SQL, LCP_FROM_ROLLUP_FLAG, LCP_UNSTORED_BIG_SQL, NEW_BROKEN_SQL, RESOURCE_SEEN_UNSTORED_BIG_SQL, SPEED_SQL, ensureBaseline, withoutStore, type BaselineKind } from './watch-baselines';
import { isFlagOn } from './runtime-flags';

/** Workspaces worth sweeping: ones that have ever sent anything. */
export async function activeWorkspaces(db: PgDriver): Promise<Array<{ id: string; name: string }>> {
  return db.query<{ id: string; name: string }>(
    `SELECT w.id, w.name
       FROM workspaces w
      WHERE EXISTS (SELECT 1 FROM rollup_daily_events r WHERE r.workspace_id = w.id)
      ORDER BY w.id`,
  );
}

/**
 * The numbers one workspace's rules need.
 *
 * TODAY IS COMPARED AGAINST ITS OWN FORTNIGHT, never against a fixed figure —
 * `watch-rules.ts` explains why: a page that always has twenty dead clicks is
 * not news, and the same page at sixty is.
 */
// PARTITION BOUNDS (scale review 2026-10-06, W1): events_v2 is partitioned by received_at, so every
// occurred_at window below carries a received_at twin. Ingest clamps occurred_at to at most five
// minutes after received_at, so `received_at > X - 5 min` drops no row the occurred_at bound keeps.
//
// ONE SLOW READ IS NOT EVERY RULE'S (2026-10-16). One site's resource_error query hit the statement
// timeout on every pass and, because gather threw, cost that workspace all ten rules, the clearing
// and the notification. With `onUnread`, a read that throws is reported and stands in as empty, so
// its rule simply does not fire this pass; the caller keeps that rule's open trips (clearMissing's
// `keepKinds`) instead of reading the silence as "it stopped". Without `onUnread` it throws as before.
export type UnreadPart = { part: string; kinds: readonly TripKind[]; message: string; waiting?: true };

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 */
export class StoreWait extends Error {}

/* [removed when published: a note that named a real site or a private business detail]
 *  not throw; a failed build, or one whose slot has passed, is a failure that pages (review of #1941). */
const missingStore = (kind: BaselineKind, notBuilt: string | undefined, wait: boolean, when: string): Error =>
  notBuilt ? new Error(`${kind} store not built: ${notBuilt}`)
    : wait ? new StoreWait(`no ${kind} store for today on a big site; ${when}`)
      : new Error(`no ${kind} store for today on a big site; its build slot has passed`);

/** The unread parts that are failures, as the job marker names them: a planned store wait is left out. */
export const unreadFailures = (unread: readonly UnreadPart[]): string[] =>
  unread.filter((u) => !u.waiting).map((u) => `${u.part}: ${String(u.message).slice(0, 80)}`);

/**
 * Hours since the workspace's latest event in the last 30 days ($1 = workspace), or null.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * idx_events_v2_ws_received (0304) newest-first to the latest-received row in the window; its occurred_at
 * L is a lower bound on the answer, so only rows received from L - 1 hour on can beat it.
 * ponytail: exact because every row has occurred_at <= received_at + 1 hour — ingest clamps occurred_at
 * to Date.now() + OCCURRED_AT_MAX_AHEAD_MS (5 min), read just after receivedAt; the hour is slack so a
 * clamp change can't turn into a false tag_quiet (watch-quiet-check.test.ts pins both). No row: null, as before.
 */
export const QUIET_HOURS_SQL = `SELECT EXTRACT(EPOCH FROM (now() - MAX(occurred_at))) / 3600 AS hours
       FROM events_v2 WHERE workspace_id = $1 AND occurred_at > now() - interval '30 days'
        AND received_at > now() - interval '30 days 5 minutes'
        AND received_at >= (SELECT occurred_at - interval '1 hour'
                              FROM events_v2 WHERE workspace_id = $1 AND occurred_at > now() - interval '30 days'
                               AND received_at > now() - interval '30 days 5 minutes'
                             ORDER BY received_at DESC LIMIT 1)`;

export async function gather(
  db: PgDriver,
  workspaceId: string,
  onUnread?: (unread: UnreadPart) => void,
  /** writeBaselines false (a dry run): the fortnight is read, never stored (watch-baselines.ts). speedFromRollup: the
   *  sweep's rollup speed read (watch-speed-rollup.ts), taken when LCP_FROM_ROLLUP_FLAG is on (CVL-717 part B). */
  opts: { writeBaselines?: boolean; speedFromRollup?: string } = {},
): Promise<WatchInput> {
  // CVL-442: a store write that fails (timeout, lock, permission, no table yet) is logged and never costs the rule:
  // the read that follows reads the fortnight itself when today's store is not there, so its answer is the old one.
  // Code ahead of 0460 (or 0460 rolled back): no table, so nothing is written and every read reads the fortnight.
  const [table] = await db.query<{ ok: boolean }>(`SELECT to_regclass('public.watch_baselines') IS NOT NULL AS ok`)
    .catch(() => [{ ok: true }]);
  const haveStore = table?.ok !== false;
  const sql = (text: string) => (haveStore ? text : withoutStore(text));
  /** The build's error this tick, if it threw: a store missing for that reason is a failure, never a wait (review of #1941). */
  const store = async (kind: BaselineKind): Promise<string | undefined> => {
    if (opts.writeBaselines === false || !haveStore) return undefined;
    try {
      await ensureBaseline(db, workspaceId, kind);
      return undefined;
    } catch (error) {
      const message = String((error as Error).message).slice(0, 200);
      console.error(`watch-store: ${workspaceId} ${kind} baseline not stored: ${message}`);
      return message;
    }
  };
  const part = async <T>(name: string, kinds: readonly TripKind[], read: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await read();
    } catch (error) {
      if (!onUnread) throw error;
      onUnread({ part: name, kinds, message: (error as Error).message, ...(error instanceof StoreWait ? { waiting: true as const } : {}) });
      return [];
    }
  };
  const [quiet] = await part('quiet', ['tag_quiet'], () => db.query<{ hours: number | null }>(QUIET_HOURS_SQL, [workspaceId]));

  const [volume] = await part('volume', [], () => db.query<{ today: number; median: number }>(
    `WITH days AS (
       SELECT day, SUM(events)::int AS events
         FROM rollup_daily_events
        WHERE workspace_id = $1 AND day > current_date - 15
        GROUP BY day
     )
     SELECT coalesce(MAX(events) FILTER (WHERE day = current_date), 0)::int AS today,
            coalesce(percentile_disc(0.5) WITHIN GROUP (ORDER BY events)
                       FILTER (WHERE day < current_date), 0)::int AS median
       FROM days`,
    [workspaceId],
  ));

  const dead = await part('dead', ['dead_clicks'], () => db.query<{ element: string; path: string; peopleToday: number; peopleMedian: number }>(
    // The answers a dead click can have (a call, a message, a download), read once over the sweep's days so the lookup
    // prunes its months like the outer read (a correlated lookup on events_v2 reads every month: cron-partition-pruning).
    // MATERIALIZED: inlined, it would be that correlated lookup again.
    `WITH answers AS MATERIALIZED (
       SELECT workspace_id, event_id, session_id, event_key, occurred_at FROM events_v2
        WHERE workspace_id = $1 AND event_key IN ('contact_click', 'outbound_click', 'file_download')
          AND occurred_at > now() - interval '16 days'
          -- events_v2 is partitioned by received_at (0013): this bound is the one that prunes.
          AND received_at > now() - interval '16 days 5 minutes'
     ),
     by_day AS (
       SELECT coalesce(nullif(e.properties->>'target_label', ''), nullif(btrim(e.properties->'elements'->0->>'text'), ''), 'an element') AS element,
              coalesce(e.path, '/') AS path,
              e.occurred_at::date AS day,
              COUNT(DISTINCT e.visitor_id)::int AS people
         FROM events_v2 e
        -- CVL-388 S14: the dead clicks every other screen counts (behavior.ts deadRows): answered ones out, and dead
        -- swipes in with the production flag on (S5).
        WHERE e.workspace_id = $1 AND ${deadRows('e', 'answers')}
          AND e.occurred_at > now() - interval '15 days'
          AND e.received_at > now() - interval '15 days 5 minutes'
        GROUP BY 1, 2, 3
     )
     SELECT element, path,
            coalesce(MAX(people) FILTER (WHERE day = current_date), 0)::int AS "peopleToday",
            coalesce(percentile_disc(0.5) WITHIN GROUP (ORDER BY people)
                       FILTER (WHERE day < current_date), 0)::int AS "peopleMedian"
       FROM by_day GROUP BY element, path
      HAVING coalesce(MAX(people) FILTER (WHERE day = current_date), 0) > 0
      ORDER BY 3 DESC LIMIT 10`,
    [workspaceId],
  ));

  const rage = await part('rage', ['rage_clicks'], () => db.query<{ element: string; path: string; peopleToday: number }>(
    `SELECT coalesce(nullif(e.properties->>'target_label', ''), nullif(btrim(e.properties->'elements'->0->>'text'), ''), 'an element') AS element,
            coalesce(e.path, '/') AS path,
            COUNT(DISTINCT e.visitor_id)::int AS "peopleToday"
       FROM events_v2 e
      WHERE e.workspace_id = $1 AND e.event_key = 'rageclick' AND e.occurred_at::date = current_date
        AND e.received_at >= current_date - interval '5 minutes'
      GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 10`,
    [workspaceId],
  ));

  const forms = await part('forms', ['form_abandon'], () => db.query<{ form: string; starts: number; submits: number }>(
    `SELECT coalesce(e.properties->>'form_id', e.properties->>'form_name', coalesce(e.path, 'a form')) AS form,
            COUNT(DISTINCT e.session_id) FILTER (WHERE e.event_key = 'form_start')::int AS starts,
            COUNT(DISTINCT e.session_id) FILTER (WHERE e.event_key = 'form_submit')::int AS submits
       FROM events_v2 e
      WHERE e.workspace_id = $1 AND e.event_key IN ('form_start', 'form_submit')
        AND e.occurred_at::date = current_date
        AND e.received_at >= current_date - interval '5 minutes'
        -- QA-124 / CVL-403: the forms the Forms room counts — only a form named Contact, Lead or Sign-up (a new
        -- filter fingerprint on a collection page is not named yet, so it never counts).
        AND coalesce(e.properties->>'form_sig' IN ${countedFormSigsSql('$1')}, false)
      GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
    [workspaceId],
  ));

  // NEW MEANS NEW: an issue first seen today. `first_seen` is its earliest
  // event, so "not in the fortnight before" is already in it — an error that
  // has been firing for a week is not news, however loud.
  //
  // ONE ISSUE, BY ITS FINGERPRINT (Errors room spec §12, Ruling R9). This read
  // `properties->>'title'`, which the tracker never sends: every exception fell
  // into one "an error" group, and a null title never matched yesterday's, so
  // everything was new every day. Only "your code" counts — never an issue set
  // aside — and the people are the ones its own events name: an own visit is
  // stamped 'own:' || fingerprint (Ruling R1) and never joins.
  const newErrors = await part('newErrors', ['new_error_group'], () => db.query<{ fingerprint: string; title: string; people: number }>(
    `SELECT g.fingerprint, g.title, COUNT(DISTINCT e.visitor_id)::int AS people
       FROM issue_groups g
       JOIN events_v2 e ON e.workspace_id = g.workspace_id AND e.issue_fingerprint = g.fingerprint
      WHERE g.workspace_id = $1 AND g.owner = 'yours' AND g.status NOT IN ('ignored', 'resolved')
        AND g.merged_into IS NULL AND g.first_seen >= current_date
        AND NOT e.is_internal AND e.occurred_at >= current_date
        AND e.received_at >= current_date - interval '5 minutes'
      GROUP BY 1, 2 ORDER BY 3 DESC, 1 LIMIT 5`,
    [workspaceId],
  ));

  /*
   * WHAT THE TRACKER WAS ALREADY SENDING AND NOBODY READ (2026-09-02).
   * [removed when published: a note that named a real site or a private business detail]
   * resource_error 812, and the commerce steps 1,654 / 644 / 574. All stored,
   * none watched. These four queries are the whole of the change on this side.
   */
  // CVL-442: the fortnight is read once a day into watch_baselines (watch-baselines.ts); same rows, same answer.
  type SpeedRow = { path: string; todayMs: number; baselineMs: number; todaySamples: number; baselineSamples: number };
  const speed = await part('speed', ['page_slow'], async () => {
    // CVL-717 part B: with lcp_from_rollup on, the sweep's own rollup read (it hands the SQL in); no lcp store, no 02:15Z slot.
    if (opts.speedFromRollup && await isFlagOn(db, LCP_FROM_ROLLUP_FLAG)) return db.query<SpeedRow>(opts.speedFromRollup, [workspaceId]);
    const notBuilt = await store('lcp');
    // [removed when published: a note that named a real site or a private business detail]
    const [unstored] = haveStore ? await db.query<{ big: boolean; wait: boolean }>(LCP_UNSTORED_BIG_SQL, [workspaceId]) : [];
    if (unstored?.big) throw missingStore('lcp', notBuilt, unstored.wait, 'it is built at 02:15Z or 03:15Z');
    return db.query<SpeedRow>(sql(SPEED_SQL), [workspaceId]);
  });

  const [commerce] = await part('commerce', ['checkout_drop'], () => db.query<{
    cartToday: number;
    cartMedian: number;
    checkoutToday: number;
    checkoutMedian: number;
  }>(
    `WITH days AS (
       SELECT e.occurred_at::date AS day,
              COUNT(DISTINCT e.session_id) FILTER (WHERE e.event_key = 'add_to_cart')::int AS carts,
              COUNT(DISTINCT e.session_id) FILTER (WHERE e.event_key = 'checkout_start')::int AS checkouts
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.event_key IN ('add_to_cart', 'checkout_start')
          AND e.occurred_at > now() - interval '15 days'
          AND e.received_at > now() - interval '15 days 5 minutes'
        GROUP BY 1
     )
     SELECT coalesce(MAX(carts) FILTER (WHERE day = current_date), 0)::int AS "cartToday",
            coalesce(percentile_disc(0.5) WITHIN GROUP (ORDER BY carts)
                       FILTER (WHERE day < current_date), 0)::int AS "cartMedian",
            coalesce(MAX(checkouts) FILTER (WHERE day = current_date), 0)::int AS "checkoutToday",
            coalesce(percentile_disc(0.5) WITHIN GROUP (ORDER BY checkouts)
                       FILTER (WHERE day < current_date), 0)::int AS "checkoutMedian"
       FROM days`,
    [workspaceId],
  ));

  // NEW MEANS NEW, the same test the error rule uses: failing today, and not in
  // the fortnight before it. A logo that has 404'd for a month is not news.
  //
  // DISTINCT URLS ON BOTH SIDES BEFORE THE COMPARE (2026-10-16). The old per-row NOT EXISTS hashed
  // every prior row: one site's widget ping (~19k resource_error a day, ~11k in the fortnight, one
  // URL) put them all in one bucket, the anti-join went quadratic and hit the 120 s statement
  // timeout every pass. Now today's URLs and the fortnight's URLs are each reduced to a set first.
  // CVL-442: "already failing in the fortnight" is read once a day (watch-baselines.ts); today's half live.
  const newBrokenResources = await part('newBrokenResources', ['resource_broken'], async () => {
    const notBuilt = await store('resource_seen');
    // [removed when published: a note that named a real site or a private business detail]
    const [unstored] = haveStore ? await db.query<{ big: boolean; wait: boolean }>(RESOURCE_SEEN_UNSTORED_BIG_SQL, [workspaceId]) : [];
    if (unstored?.big) throw missingStore('resource_seen', notBuilt, unstored.wait, 'it is built at 02:00Z');
    return db.query<{ url: string; people: number; status: string | null }>(sql(NEW_BROKEN_SQL), [workspaceId]);
  });

  const [bots] = await part('bots', ['bot_storm'], async () => {
    await store('bots');
    return db.query<{ today: number; median: number }>(sql(BOTS_SQL), [workspaceId]);
  });

  return {
    hoursSinceLastEvent: quiet?.hours ?? null,
    eventsToday: volume?.today ?? 0,
    eventsMedian: volume?.median ?? 0,
    deadClicks: dead,
    rageClicks: rage,
    forms,
    newErrors,
    speed,
    commerce: commerce ?? null,
    newBrokenResources,
    botsToday: bots?.today ?? 0,
    botsMedian: bots?.median ?? 0,
  };
}

/**
 * Write what tripped, once per thing.
 *
 * THE UPSERT IS WHAT MAKES A TWO-MINUTE SWEEP SAFE. Without it a form broken
 * since Tuesday produces a row every two minutes; with it, the same thing seen
 * again only moves `last_seen_at`, and `notified_at` survives — so it cannot be
 * announced twice.
 */
export async function recordTrips(
  db: PgDriver,
  workspaceId: string,
  trips: readonly (Trip & { key: string })[],
): Promise<void> {
  for (const trip of trips) {
    await db.query(
      `INSERT INTO watch_trips (workspace_id, trip_key, kind, severity, what)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (workspace_id, trip_key) WHERE cleared_at IS NULL
       DO UPDATE SET last_seen_at = now(), what = EXCLUDED.what`,
      [workspaceId, trip.key, trip.kind, trip.severity, trip.what],
    );
  }
}

/**
 * Trips that fired and have stopped firing get cleared, so the same thing can
 * legitimately alarm again if it comes back. Without this a form fixed on
 * Monday can never trip again when it breaks on Friday.
 */
export async function clearMissing(
  db: PgDriver,
  workspaceId: string,
  stillFiring: readonly string[],
  /** Kinds whose read failed this pass (gather's onUnread): unknown, so never cleared. */
  keepKinds: readonly string[] = [],
): Promise<void> {
  await db.query(
    `UPDATE watch_trips SET cleared_at = now()
      WHERE workspace_id = $1 AND cleared_at IS NULL AND NOT (trip_key = ANY($2::text[]))
        AND NOT (kind = ANY($3::text[]))`,
    [workspaceId, stillFiring, keepKinds],
  );
}

/**
 * WHAT IS STILL WRONG, for a reader rather than for a notifier.
 *
 * This answers "what is wrong right now", for a reader: the strip on the home page and Ask's own
 * opening context both need the trip to stay visible AFTER the phone buzzed.
 * Reading it changes nothing.
 */
export async function openTrips(db: PgDriver, workspaceId: string) {
  return db.query<{ kind: string; what: string; severity: number; subject: string; first_seen_at: string }>(
    `SELECT kind, what, severity,
            -- Derived, not stored — see apps/web/watch-sql.mjs for why.
            regexp_replace(trip_key, '^[^:]+:[^:]+:', '') AS subject,
            to_char(first_seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS first_seen_at
       FROM watch_trips
      -- CVL-388 S9: a trip the owner said is Not a problem (markTodo sets dismissed_at) is not wrong now.
      WHERE workspace_id = $1 AND cleared_at IS NULL AND dismissed_at IS NULL
      ORDER BY severity ASC, first_seen_at DESC LIMIT 10`,
    [workspaceId],
  );
}
