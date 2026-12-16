/**
 * CVL-498 (owner 2026-10-26: YES) — flag the likely bots that visited before sessions.likely_bot existed.
 *
 * 0380 added likely_bot forward only; the first flagged session started 2026-10-18 12:32:23Z. Before it, every
 * visit counts as real on every screen, though its events already carried the server-scored bot signal `_bs`
 * (/api/ingest recomputes it from the mask; a client's own `_bs` is dropped). The rule is ingest's own: a session is a
 * likely bot when any of its events reached LIKELY_BOT_SCORE. Applied here to sessions that started before the flag
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Bounded at every step (review, 2026-10-26):
 * - the candidates are read one day of events at a time, each page in its own transaction with a statement_timeout;
 * - --apply checks the 02:00–04:00 UTC window before EVERY batch and stops when it closes (a re-run carries on);
 * - each batch is one transaction holding pg_try_advisory_xact_lock(LOCK_KEY): two runs never write at once, and the
 *   lock cannot outlive its transaction on a pooled connection (a session lock could);
 * - each batch marks its visits' UTC start days in rollup_daily_dirty in the same statement (as session-relabel), and
 *   the site's VISIT rollups alone are marked for rebuild: likely_bot is read only by the sessions side (events
 *   rollups and funnel_daily never read it), so the events rebuild requestRebuild would add is not asked for.
 * workspace_stats follows each flagged row through 0482's trigger: --apply needs it live (bots0482Live).
 */
import { LIKELY_BOT_SCORE } from './bot-signals';
import type { PgDriver } from './driver';
import { REBUILD_NOW, REBUILD_PENDING, offPeak } from './rollup-rebuild';

export const BOT_FLAG_START = '2026-10-18T12:32:23.205Z';
export const LOCK_KEY = 498_001; // CVL-498
const PAGE_TIMEOUT = '30s';
const DAY_MS = 86_400_000;

export interface LikelyBotBackfill {
  workspace_id: string;
  candidates: number;
  /** Of the candidates, the visits Home counts today (not internal, a visit): what the numbers lose. */
  counted_visits: number;
  /** counted_visits by the site's report day. */
  counted_by_day: Record<string, number>;
  home_visits_before: number;
  home_visits_after: number;
  flagged: number;
  applied: boolean;
  /** Why --apply stopped before the end: the window closed, or another run holds the lock. */
  stopped: 'window' | 'locked' | null;
}

/** 0482 is live: the switcher's function leaves likely bots out AND its trigger on likely_bot exists. */
export async function bots0482Live(driver: Pick<PgDriver, 'query'>): Promise<boolean> {
  const [r] = await driver.query<{ fn: boolean; trg: boolean }>(
    `SELECT coalesce((SELECT bool_or(p.prosrc LIKE '%not new.likely_bot%') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                       WHERE n.nspname = 'public' AND p.proname = 'workspace_stats_count_session'), false) AS fn,
            EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.sessions'::regclass AND tgname = 'sessions_count_bot' AND NOT tgisinternal) AS trg`,
  );
  return Boolean(r?.fn && r?.trg);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function backfillLikelyBot(
  driver: PgDriver,
  workspaceId: string,
  opts: { apply: boolean; batchSize?: number; sleepMs?: number; before?: string; clock?: () => Date },
): Promise<LikelyBotBackfill> {
  const batchSize = opts.batchSize ?? 1000;
  const before = opts.before ?? BOT_FLAG_START;
  const clock = opts.clock ?? (() => new Date());
  const bounded = <T>(fn: (tx: PgDriver) => Promise<T>) => driver.transaction(async (tx) => {
    await tx.exec(`SELECT set_config('statement_timeout', '${PAGE_TIMEOUT}', true)`);
    return fn(tx);
  });

  // The rule's sessions, one UTC day of events at a time, from a week before the site was created to the cutoff.
  const [w] = await driver.query<{ created: string }>('SELECT created_at::text AS created FROM workspaces WHERE id = $1', [workspaceId]);
  if (!w) throw new Error(`backfillLikelyBot: unknown workspace ${workspaceId}`);
  const ids = new Set<string>();
  const end = Date.parse(before);
  for (let d = Date.parse(`${isoDay(Date.parse(w.created) - 7 * DAY_MS)}T00:00:00Z`); d <= end; d += DAY_MS) {
    const page = await bounded((tx) => tx.query<{ session_id: string }>(
      `SELECT DISTINCT session_id FROM events_v2
        WHERE workspace_id = $1 AND session_id IS NOT NULL AND occurred_at >= $2::timestamptz AND occurred_at < $3::timestamptz
          AND jsonb_typeof(properties->'_bs') = 'number' AND (properties->>'_bs')::numeric >= $4`,
      [workspaceId, new Date(d).toISOString(), new Date(d + DAY_MS).toISOString(), LIKELY_BOT_SCORE],
    ));
    for (const r of page) ids.add(r.session_id);
  }
  const candidates: Array<{ session_id: string; counted: boolean; d: string }> = [];
  const all = [...ids];
  for (let i = 0; i < all.length; i += batchSize) {
    candidates.push(...await bounded((tx) => tx.query<{ session_id: string; counted: boolean; d: string }>(
      `SELECT s.session_id, (NOT s.is_internal AND s.is_visit) AS counted,
              (s.started_at AT TIME ZONE w.report_timezone)::date::text AS d
         FROM sessions s JOIN workspaces w ON w.id = s.workspace_id
        WHERE s.workspace_id = $1 AND s.session_id = ANY($2::text[]) AND NOT s.likely_bot AND s.started_at < $3::timestamptz
          -- CVL-1016: a visit that bought is never a likely bot. Read here, not re-checked in the write below: the
          -- backfill touches only visits that started before 2026-10-18, which cannot buy between the read and the write.
          AND NOT s.converted
        ORDER BY s.started_at, s.session_id`,
      [workspaceId, all.slice(i, i + batchSize), before],
    )));
  }
  const homeVisits = async () => (await driver.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM sessions WHERE workspace_id = $1 AND NOT is_internal AND is_visit AND NOT likely_bot',
    [workspaceId],
  ))[0]!.n;
  const counted = candidates.filter((c) => c.counted);
  const countedByDay: Record<string, number> = {};
  for (const c of counted) countedByDay[c.d] = (countedByDay[c.d] ?? 0) + 1;
  const homeBefore = await homeVisits();

  let flagged = 0;
  let stopped: LikelyBotBackfill['stopped'] = null;
  if (opts.apply) {
    for (let i = 0; i < candidates.length; i += batchSize) {
      if (!offPeak(clock())) { stopped = 'window'; break; }
      const batch = candidates.slice(i, i + batchSize).map((c) => c.session_id);
      const n = await bounded(async (tx) => {
        const [lock] = await tx.query<{ ok: boolean }>('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_KEY]);
        if (!lock?.ok) return null;
        // CVL-442 S8 (as session-relabel): the visits' UTC start days, what rollup_daily_paths keys on, are marked in
        // the same statement, so a run that dies after a batch has not lost them (a re-run finds no change).
        const rows = await tx.query<{ n: number }>(
          `WITH u AS (
             UPDATE sessions s SET likely_bot = true
               FROM unnest($2::text[]) AS v(session_id)
              WHERE s.workspace_id = $1 AND s.session_id = v.session_id AND NOT s.likely_bot
             RETURNING s.workspace_id, s.started_at),
           d AS (
             INSERT INTO rollup_daily_dirty (workspace_id, day)
             SELECT DISTINCT workspace_id, (started_at AT TIME ZONE 'UTC')::date FROM u
             ON CONFLICT (workspace_id, day) DO UPDATE SET marked_at = clock_timestamp())
           SELECT count(*)::int AS n FROM u`,
          [workspaceId, batch],
        );
        return rows[0]?.n ?? 0;
      });
      if (n === null) { stopped = 'locked'; break; }
      flagged += n;
      if (opts.sleepMs && i + batchSize < candidates.length) await sleep(opts.sleepMs);
    }
    // CVA-6: the visit rollups already folded these visits as real (the writer never re-reads an in-place UPDATE):
    // rebuild them, now inside the window, else pending; a -1 already there is never weakened.
    if (flagged > 0) {
      await driver.exec(
        `UPDATE rollup_state SET sessions_v = CASE WHEN sessions_v = ${REBUILD_NOW} THEN ${REBUILD_NOW} ELSE $2 END WHERE workspace_id = $1`,
        [workspaceId, offPeak(clock()) ? REBUILD_NOW : REBUILD_PENDING],
      );
    }
  }
  return {
    workspace_id: workspaceId,
    candidates: candidates.length,
    counted_visits: counted.length,
    counted_by_day: countedByDay,
    home_visits_before: homeBefore,
    home_visits_after: opts.apply ? await homeVisits() : homeBefore - counted.length,
    flagged,
    applied: opts.apply,
    stopped,
  };
}
