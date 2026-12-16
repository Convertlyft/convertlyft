/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * suggestFunnels reads the last AUTOCONFIG_WINDOW_DAYS of events_v2 about ten times. On a site over the live
 * size that took seconds per read and the connect pool's statement timeout cancelled it. So: a site whose page
 * views in the window (from the rollups, never events_v2) are over SUGGEST_LIVE_MAX_PAGEVIEWS is answered from
 * the row the funnel-daily job wrote in the night window; a small site is worked out live, as before.
 * A read never writes (S16-2): the route only reads this row.
 */
import type { PgDriver } from './driver';
import { AUTOCONFIG_WINDOW_DAYS } from './autoconfig';
import { suggestFunnels, type SuggestResult } from './funnel-suggest';

/** The same live limit as a funnel's window (apps/web/funnel-keys-sql.mjs FUNNEL_LIVE_MAX_PAGEVIEWS). */
export const SUGGEST_LIVE_MAX_PAGEVIEWS = 50_000;

/* [removed when published: a note that named a real site or a private business detail] */
export type StoredSuggestResult = (SuggestResult & { workedOutAt?: string }) | { status: 'pending'; reason: string; windowDays: number };

type Reader = Pick<PgDriver, 'query'>;

/** Page views in the suggestion window, from the daily rollups (cheap at any size). */
export async function suggestWindowPageviews(db: Reader, ws: string, now: Date = new Date()): Promise<number> {
  const from = new Date(now.getTime() - AUTOCONFIG_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const [row] = await db.query<{ n: string | number }>(
    `select coalesce(sum(events), 0)::bigint n from rollup_daily_events
      where workspace_id = $1 and event_key = 'pageview' and day >= $2::date`,
    [ws, from],
  );
  return Number(row?.n ?? 0);
}

/** The sites over the live size, for the night job (one rollup read for all of them). */
export async function bigSuggestSites(db: Reader, now: Date = new Date(), min: number = SUGGEST_LIVE_MAX_PAGEVIEWS): Promise<string[]> {
  const from = new Date(now.getTime() - AUTOCONFIG_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const rows = await db.query<{ workspace_id: string }>(
    `select workspace_id from rollup_daily_events where event_key = 'pageview' and day >= $1::date
      group by 1 having sum(events) > $2 order by 1`,
    [from, min],
  );
  return rows.map((r) => r.workspace_id);
}

export const isBigForSuggest = async (db: Reader, ws: string, now?: Date) =>
  (await suggestWindowPageviews(db, ws, now)) > SUGGEST_LIVE_MAX_PAGEVIEWS;

/* [removed when published: a note that named a real site or a private business detail] */
export async function readStoredSuggestions(db: Reader, ws: string, pendingReason: string): Promise<StoredSuggestResult> {
  const [row] = await db.query<{ result: SuggestResult; worked_out_at: string | Date }>(
    'select result, worked_out_at from funnel_suggestions where workspace_id = $1', [ws]);
  if (!row) return { status: 'pending', reason: pendingReason, windowDays: AUTOCONFIG_WINDOW_DAYS };
  return { ...row.result, workedOutAt: new Date(row.worked_out_at).toISOString() };
}

/** The job's half: work one site's suggestions out (its own long statement timeout) and store them whole. */
export async function workOutSuggestions(db: PgDriver, ws: string, statementTimeoutMs: number): Promise<SuggestResult> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local statement_timeout = ${Math.trunc(statementTimeoutMs)}`);
    const result = await suggestFunnels(tx, ws);
    await tx.exec(
      `insert into funnel_suggestions (workspace_id, result, worked_out_at) values ($1, $2::jsonb, now())
       on conflict (workspace_id) do update set result = excluded.result, worked_out_at = excluded.worked_out_at`,
      [ws, JSON.stringify(result)],
    );
    return result;
  });
}
