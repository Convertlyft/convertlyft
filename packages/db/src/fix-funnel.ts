import type { PgDriver } from './driver';

/**
 * CVL-461 S5 — THE FIX FUNNEL, per site (workspace) and UTC day, from what is already stored:
 *   - the browser's steps: the app's own tag sends `fix_funnel` events (apps/web/src/dashboard/internals/
 *     fix-funnel-track.js) into the app's dogfood workspace, each naming the site worked on (`properties.ws`);
 *   - the MCP door's calls that were answered (api_audit, surface 'mcp', status below 400): Site audit read
 *     (cvl_seo_audit) and a to-do mark (cvl_todo_mark; its preview and its apply look alike there, so it is
 *     counted as asked, not as saved);
 *   - a confirmed fix: a crawl to-do (seo.crawl-problem, or seo.crawl-more: the smaller ones rolled up; never
 *     seo.crawl-stale, which asks for a crawl) whose check no longer finds it
 *     (todos.status confirmed_fixed), on the day it was verified. A to-do that came back since is not counted.
 * Read only. `appWorkspaceId` is the workspace the app's tag sends to (scripts/dogfood-tag.mjs).
 */
export interface FunnelDay {
  day: string;
  workspace_id: string;
  audit_view: number;
  issue_open: number;
  copy_developer: number;
  fix_claimed: number;
  recheck_verdict: number;
  /** Pages "Check again" found fixed, summed over the day's answers. */
  recheck_pages_fixed: number;
  mcp_audit: number;
  mcp_todo_mark: number;
  confirmed: number;
}

const STEPS = ['audit_view', 'issue_open', 'copy_developer', 'fix_claimed', 'recheck_verdict'] as const;

export async function fixFunnel(db: PgDriver, { days, appWorkspaceId }: { days: number; appWorkspaceId: string }): Promise<FunnelDay[]> {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error('days must be a whole number from 1 to 90');
  const rows = await db.query<Record<string, unknown>>(
    `with win as (select (((now() at time zone 'UTC')::date - ($1::int - 1))::timestamp at time zone 'UTC') as since),
     steps as (
       select (e.received_at at time zone 'UTC')::date as day, e.properties->>'ws' as ws, e.properties->>'step' as metric,
              case when e.properties->>'fixed' ~ '^[0-9]{1,6}$' then (e.properties->>'fixed')::int else 0 end as pages
         from events_v2 e, win
        where e.workspace_id = $2::uuid and e.event_key = 'fix_funnel' and e.received_at >= win.since
          and e.properties->>'step' = any($3::text[]) and e.properties->>'ws' ~ '^[0-9a-f-]{36}$'
       union all
       select (a.at at time zone 'UTC')::date, a.workspace_id::text,
              case a.operation when 'tools/call cvl_seo_audit' then 'mcp_audit' else 'mcp_todo_mark' end, 0
         from api_audit a, win
        where a.surface = 'mcp' and a.at >= win.since and a.workspace_id is not null and a.status < 400
          and a.operation in ('tools/call cvl_seo_audit', 'tools/call cvl_todo_mark')
       union all
       select (t.verified_at at time zone 'UTC')::date, t.workspace_id::text, 'confirmed', 0
         from todos t
         join insights i on i.workspace_id = t.workspace_id and 'insight:' || i.stable_key = t.problem_key, win
        where t.status = 'confirmed_fixed' and t.verified_at >= win.since and i.rule_id in ('seo.crawl-problem', 'seo.crawl-more')
     )
     select to_char(day, 'YYYY-MM-DD') as day, ws as workspace_id,
            ${STEPS.map((s) => `count(*) filter (where metric = '${s}')::int as ${s}`).join(', ')},
            coalesce(sum(pages) filter (where metric = 'recheck_verdict'), 0)::int as recheck_pages_fixed,
            count(*) filter (where metric = 'mcp_audit')::int as mcp_audit,
            count(*) filter (where metric = 'mcp_todo_mark')::int as mcp_todo_mark,
            count(*) filter (where metric = 'confirmed')::int as confirmed
       from steps group by day, ws order by day, ws`,
    [days, appWorkspaceId, STEPS],
  );
  return rows as unknown as FunnelDay[];
}
