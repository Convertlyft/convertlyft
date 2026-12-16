/**
 * IS EACH PLACE GETTING ITS MESSAGES — the Destinations page's per-place read
 * (app audit 2026-09-30, 06-follow-up/destinations).
 *
 * `destinationActivity` (destination-store.ts) counts every row a place ever had,
 * with no window, and at the projected scale 92-99% of those rows are the daily
 * limit holding messages back. A count with no window answers nothing an owner
 * asks, so this one names its window and splits the outcomes the owner reads
 * differently:
 *
 *   delivered      reached the place (a test never counts: `reason <> 'test'`)
 *   not_delivered  MESSAGES that failed and never got through, not retries — the
 *                  error sweep tries a message up to five times and each try is a row
 *   held_back      skipped by the daily limit (`skip_code = 'daily_limit'`, 0219):
 *                  the owner is missing messages
 *   not_sent       every other skip: switched off, its setting, already sent, set aside
 *
 * And, over all time rather than the window, what the status needs: the latest
 * message attempt (delivered or failed), the last delivery, the latest failure with
 * its sentence, and the run of failures since the last delivery.
 *
 * Every read is scoped by `workspace_id`. A leaf over the two tables 0134 made.
 */

import type { DestinationStore } from './destination-store';

export interface DestinationWeek {
  destination_id: string;
  days: number;
  delivered: number;
  not_delivered: number;
  held_back: number;
  /** Held back in the last rolling 24 hours — the limit's own window. */
  held_back_24h: number;
  not_sent: number;
  last_delivered_at: string | null;
  /** The latest message attempt that reached a transport: delivered or failed. */
  latest: { at: string; outcome: 'delivered' | 'failed' } | null;
  latest_failure: { at: string; because: string } | null;
  /** The first failure after the last delivery, and how many messages failed since. */
  failing_since: string | null;
  failing_count: number;
}

const iso = (value: unknown): string | null =>
  value === null || value === undefined ? null : new Date(value as string).toISOString();

export async function destinationWeek(
  db: DestinationStore,
  workspaceId: string,
  days: number,
): Promise<DestinationWeek[]> {
  const window = await db.query<{
    destination_id: string;
    delivered: string | number;
    held_back: string | number;
    held_back_24h: string | number;
    not_sent: string | number;
    not_delivered: string | number;
  }>(
    `with w as (
       select d.id, d.destination_id, d.stable_key, d.outcome, d.skip_code, d.attempted_at
         from destination_deliveries d
        where d.workspace_id = $1 and d.reason <> 'test'
          and d.attempted_at > now() - make_interval(days => $2::int)
     )
     select dest.id as destination_id,
            count(w.id) filter (where w.outcome = 'delivered') as delivered,
            count(w.id) filter (where w.outcome = 'skipped' and w.skip_code = 'daily_limit') as held_back,
            count(w.id) filter (where w.outcome = 'skipped' and w.skip_code = 'daily_limit'
                                  and w.attempted_at > now() - interval '1 day') as held_back_24h,
            count(w.id) filter (where w.outcome = 'skipped' and w.skip_code is distinct from 'daily_limit') as not_sent,
            count(distinct coalesce(w.stable_key, w.id::text)) filter (
              where w.outcome = 'failed' and not exists (
                select 1 from destination_deliveries x
                 where x.destination_id = w.destination_id and x.stable_key = w.stable_key
                   and x.outcome = 'delivered' and x.reason <> 'test')) as not_delivered
       from destinations dest
       left join w on w.destination_id = dest.id
      where dest.workspace_id = $1
      group by dest.id, dest.created_at
      order by dest.created_at`,
    [workspaceId, days],
  );

  const history = await db.query<{
    destination_id: string;
    last_delivered_at: unknown;
    latest_at: unknown;
    latest_outcome: 'delivered' | 'failed' | null;
    latest_failure_at: unknown;
    latest_failure_because: string | null;
    failing_since: unknown;
    failing_count: string | number | null;
  }>(
    `select dest.id as destination_id,
            ld.at as last_delivered_at,
            la.at as latest_at, la.outcome as latest_outcome,
            lf.at as latest_failure_at, lf.because as latest_failure_because,
            run.since as failing_since, run.n as failing_count
       from destinations dest
       left join lateral (
         select attempted_at as at from destination_deliveries
          where destination_id = dest.id and outcome = 'delivered' and reason <> 'test'
          order by attempted_at desc limit 1) ld on true
       left join lateral (
         select attempted_at as at, outcome from destination_deliveries
          where destination_id = dest.id and outcome in ('delivered', 'failed') and reason <> 'test'
          order by attempted_at desc, id desc limit 1) la on true
       left join lateral (
         select attempted_at as at, because from destination_deliveries
          where destination_id = dest.id and outcome = 'failed' and reason <> 'test'
          order by attempted_at desc, id desc limit 1) lf on true
       left join lateral (
         select min(attempted_at) as since, count(distinct coalesce(stable_key, id::text)) as n
           from destination_deliveries
          where destination_id = dest.id and outcome = 'failed' and reason <> 'test'
            and attempted_at > coalesce(ld.at, '-infinity'::timestamptz)) run on true
      where dest.workspace_id = $1`,
    [workspaceId],
  );
  const byId = new Map(history.map((h) => [h.destination_id, h]));

  return window.map((w) => {
    const h = byId.get(w.destination_id);
    const latestAt = iso(h?.latest_at);
    const failureAt = iso(h?.latest_failure_at);
    return {
      destination_id: w.destination_id,
      days,
      delivered: Number(w.delivered),
      not_delivered: Number(w.not_delivered),
      held_back: Number(w.held_back),
      held_back_24h: Number(w.held_back_24h),
      not_sent: Number(w.not_sent),
      last_delivered_at: iso(h?.last_delivered_at),
      latest: latestAt && h?.latest_outcome ? { at: latestAt, outcome: h.latest_outcome } : null,
      latest_failure: failureAt ? { at: failureAt, because: h?.latest_failure_because ?? '' } : null,
      failing_since: iso(h?.failing_since),
      failing_count: Number(h?.failing_count ?? 0),
    };
  });
}
