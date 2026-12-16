create or replace function admin_private.cost_of_actions(p_since date, p_ws uuid default null)
returns table (kind text, actions integer, typical_usd numeric, p90_usd numeric, max_usd numeric,
               cost_usd numeric, charged_credits bigint, absorbed_usd numeric, workspaces integer)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
#variable_conflict use_column
begin
  return query
    with per_action as (
      select v.action_id,
             min(v.action_kind) as kind,
             min(v.workspace_id::text) as ws,
             coalesce(sum(v.cost_usd), 0) as usd,
             coalesce(sum(v.cost_usd) filter (where v.billed_to = 'account'), 0) as billed_usd,
             coalesce(sum(v.cost_usd) filter (where v.billed_to = 'convertlyft'), 0) as absorbed_usd
        from public.vendor_calls v
       where v.action_id is not null
         and (p_ws is null or v.workspace_id = p_ws)
       group by v.action_id
      having min(v.created_at) >= p_since::timestamp at time zone 'UTC'
    )
    select a.kind,
           count(*)::integer,
           round(percentile_cont(0.5) within group (order by a.usd)::numeric, 6),
           round(percentile_cont(0.9) within group (order by a.usd)::numeric, 6),
           round(max(a.usd)::numeric, 6),
           round(sum(a.usd)::numeric, 6),
           sum(public.cvl_credits_for_usd(a.billed_usd))::bigint,
           round(sum(a.absorbed_usd)::numeric, 6),
           count(distinct a.ws)::integer
      from per_action a
     group by a.kind
     order by sum(a.usd) desc;
end $$;
revoke all on function admin_private.cost_of_actions(date, uuid) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function admin_private.cost_of_actions(date, uuid) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function admin_private.cost_of_actions(date, uuid) from service_role';
  end if;
end $$;

grant execute on function admin_private.cost_of_actions(date, uuid) to cvl_admin;
