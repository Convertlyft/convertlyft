/**
 * CVL-388 S21 — the Monday report's "top 3 to fix" (errors-seer.md item 10): the weekly half of the alert budget,
 * which sends instantly only an error that came back or a new one on a money page (error-notify.ts). Read here,
 * rendered by the Monday report (S22). Yours to fix only; money pages first, then by visits hit in the window;
 * at most 3. The window is two UTC instants (the site's own week edges, as the report computes them).
 *
 * ponytail: reads the window's error events for the site's Yours-to-fix groups (index by fingerprint); moves to the
 * S20-2 `issue` rollup grain with the room once V389 is on.
 */
import type { PgDriver } from './driver';
import { MONEY_TYPES } from './error-lane';
import { ERROR_LANES, ERROR_STATES } from './owner-words';
import { notBotVisit } from './error-bots';

export interface WeeklyError {
  fingerprint: string; ref: string; title: string; lane: string; state: string; state_word: string;
  visits: number; money_page: boolean;
}

const STATE_WORD: Record<string, string> = {
  new: ERROR_STATES.new, escalating: ERROR_STATES.escalating, regressed: ERROR_STATES.regressed, ongoing: 'Ongoing',
};

/** laneOf(...) === 'yours' (error-lane.ts), as a condition over issue_groups `g`. */
const YOURS = `g.owner = 'yours' and g.status in ('new', 'ongoing', 'escalating', 'regressed') and g.merged_into is null
  and not (g.kind = 'exception' and g.has_stack is false and coalesce(g.owner_source, '') not in ('owner', 'judged'))`;

export async function weeklyErrorsToFix(
  driver: PgDriver, workspaceId: string, window: { from: string; to: string },
): Promise<WeeklyError[]> {
  // CVL-516: likely-bot visits left out, as the room counts (error-bots.ts; off, the old statement).
  const bots = notBotVisit('e', { startedFrom: "$2::timestamptz - interval '1 day'" });
  const rows = await driver.query<{ fingerprint: string; title: string; status: string; visits: number; money: number }>(
    `with grp as (select g.fingerprint, g.title, g.status from issue_groups g where g.workspace_id = $1 and ${YOURS}),
     src as (select s.fingerprint, coalesce(s.merged_into, s.fingerprint) as into_fp from issue_groups s
       where s.workspace_id = $1 and (s.fingerprint in (select fingerprint from grp) or s.merged_into in (select fingerprint from grp))),
     ev as (select src.into_fp fp, e.session_id,
         ((case when pt.status = 'confirmed' or (pt.status = 'estimated' and pt.platform_certain is true) then pt.type end)
            in (${MONEY_TYPES.map((t) => `'${t}'`).join(', ')}) or e.path ~ '(^|/)(cart|checkouts?)(/|$)') as money
       from events_v2 e join src on src.fingerprint = e.issue_fingerprint
       left join page_types pt on pt.workspace_id = e.workspace_id and pt.path_key = cvl_page_path_key(e.path)${bots.join}
       where e.workspace_id = $1 and not e.is_internal and e.session_id is not null
         and e.occurred_at >= $2::timestamptz and e.occurred_at < $3::timestamptz${bots.where})
     select g.fingerprint, g.title, g.status, count(distinct ev.session_id)::int visits,
       count(distinct ev.session_id) filter (where ev.money)::int money
       from grp g join ev on ev.fp = g.fingerprint
      group by 1, 2, 3
      order by (count(distinct ev.session_id) filter (where ev.money) > 0) desc, count(distinct ev.session_id) desc, g.fingerprint
      limit 3`,
    [workspaceId, window.from, window.to],
  );
  return rows.map((r) => ({
    fingerprint: r.fingerprint, ref: `CVL-E${r.fingerprint.toLowerCase().slice(0, 8)}`, title: r.title,
    lane: ERROR_LANES.yours, state: r.status, state_word: STATE_WORD[r.status] ?? r.status,
    visits: r.visits, money_page: r.money > 0,
  }));
}
