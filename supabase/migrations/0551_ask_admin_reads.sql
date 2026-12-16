set local lock_timeout = '3s';
set local statement_timeout = '30s';

create or replace function admin_private.ask_runner_days(p_since timestamptz)
returns table (
  day date, lane text, turns bigint, done bigint, failed bigint, cancelled bigint, ended_empty bigint, stepped_up bigint,
  p50_ms double precision, p95_ms double precision, calls bigint, input_tokens bigint, output_tokens bigint,
  cached_input_tokens bigint, vendor_usd numeric, estimated_usd numeric, unpriced bigint, openrouter_usd numeric, trail_usd numeric
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_since is null or p_since < now() - interval '90 days' then
    raise exception 'ask_runner_days: since must be within the last 90 days';
  end if;
  return query
    with t as (
      select k.id, (k.created_at at time zone 'UTC')::date as d, k.run_state,
             coalesce((select s.output->>'lane' from public.ask_steps s where s.turn_id = k.id and s.step_no = 1), 'unknown') as l,
             (select s.outcome from public.ask_steps s where s.turn_id = k.id order by s.step_no desc limit 1) as last_outcome,
             exists (select 1 from public.ask_steps s where s.turn_id = k.id and s.outcome = 'stepped_up') as stepped,
             case when k.run_state in ('done', 'failed')
                  then extract(epoch from ((select max(s.finished_at) from public.ask_steps s where s.turn_id = k.id) - k.created_at)) * 1000
             end as ms,
             (select coalesce(sum(round((s.output->>'cost_usd')::numeric, 6)), 0) from public.ask_steps s
               where s.turn_id = k.id and jsonb_typeof(s.output->'cost_usd') = 'number') as trail
        from public.ask_turns k
       where k.run_state is not null and k.created_at >= p_since
    ), c as (
      select v.action_id as id, count(*) as n,
             sum(v.input_tokens)::bigint as tin, sum(v.output_tokens)::bigint as tout,
             sum(case when jsonb_typeof(v.meta->'cachedInputTokens') = 'number' then (v.meta->>'cachedInputTokens')::bigint end)::bigint as tcached,
             sum(v.cost_usd) filter (where v.cost_source = 'vendor') as usd_vendor,
             sum(v.cost_usd) filter (where v.cost_source = 'estimated') as usd_est,
             count(*) filter (where v.cost_usd is null) as no_cost,
             sum(v.cost_usd) filter (where v.vendor = 'openrouter') as usd_or
        from public.vendor_calls v
       where v.feature = 'ask' and v.action_id in (select t.id from t)
       group by v.action_id
    )
    select t.d, t.l, count(*)::bigint,
           (count(*) filter (where t.run_state = 'done'))::bigint,
           (count(*) filter (where t.run_state = 'failed'))::bigint,
           (count(*) filter (where t.run_state = 'cancelled'))::bigint,
           (count(*) filter (where t.last_outcome = 'empty'))::bigint,
           (count(*) filter (where t.stepped))::bigint,
           percentile_cont(0.5) within group (order by t.ms) filter (where t.ms is not null),
           percentile_cont(0.95) within group (order by t.ms) filter (where t.ms is not null),
           coalesce(sum(c.n), 0)::bigint, coalesce(sum(c.tin), 0)::bigint, coalesce(sum(c.tout), 0)::bigint,
           coalesce(sum(c.tcached), 0)::bigint,
           coalesce(sum(c.usd_vendor), 0)::numeric, coalesce(sum(c.usd_est), 0)::numeric, coalesce(sum(c.no_cost), 0)::bigint,
           coalesce(sum(c.usd_or), 0)::numeric, coalesce(sum(t.trail), 0)::numeric
      from t left join c on c.id = t.id
     group by t.d, t.l
     order by t.d, t.l;
end $$;

create or replace function admin_private.ask_runner_routing(p_since timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  out jsonb;
begin
  if p_since is null or p_since < now() - interval '90 days' then
    raise exception 'ask_runner_routing: since must be within the last 90 days';
  end if;
  with t as (
    select k.id from public.ask_turns k where k.run_state is not null and k.created_at >= p_since
  ), s1 as (
    select s.output from public.ask_steps s join t on t.id = s.turn_id where s.step_no = 1
  ), st as (
    select s.output from public.ask_steps s join t on t.id = s.turn_id
  ), j as (
    select v.cost_usd, case when jsonb_typeof(v.meta->'confidence') = 'number' then (v.meta->>'confidence')::double precision end as conf
      from public.vendor_calls v where v.feature = 'ask' and v.vendor = 'typesafe' and v.action_id in (select t.id from t)
  )
  select jsonb_build_object(
    'turns', (select count(*) from t),
    'lanes', coalesce((select jsonb_agg(jsonb_build_object('lane', q.lane, 'picked', q.picked, 'live', q.live, 'turns', q.n) order by q.lane, q.picked, q.live)
                         from (select coalesce(output->>'lane', 'unknown') as lane, output->'route'->>'lane' as picked,
                                      coalesce(output->'route'->>'live', 'false') = 'true' as live, count(*) as n
                                 from s1 group by 1, 2, 3) q), '[]'::jsonb),
    'router', coalesce((select jsonb_agg(jsonb_build_object('by', q.by, 'why', q.why, 'turns', q.n) order by q.by, q.why)
                          from (select coalesce(output->'route'->>'by', 'none') as by, output->'route'->>'why' as why, count(*) as n
                                  from s1 group by 1, 2) q), '[]'::jsonb),
    'jev', jsonb_build_object('calls', (select count(*) from j), 'unpriced', (select count(*) from j where j.cost_usd is null),
                              'confidence_p50', (select percentile_cont(0.5) within group (order by j.conf) from j where j.conf is not null),
                              'confidence_min', (select min(j.conf) from j)),
    'step_ups', coalesce((select jsonb_agg(jsonb_build_object('from', q.f, 'to', q.t, 'steps', q.n) order by q.f, q.t)
                            from (select output->'stepped_up'->>'from' as f, output->'stepped_up'->>'to' as t, count(*) as n
                                    from st where output ? 'stepped_up' group by 1, 2) q), '[]'::jsonb),
    'backups', coalesce((select jsonb_agg(jsonb_build_object('lane', q.lane, 'model', q.model, 'steps', q.n) order by q.lane, q.model)
                           from (select output->>'lane' as lane, output->>'model' as model, count(*) as n
                                   from st where output->>'backup' = 'true' group by 1, 2) q), '[]'::jsonb),
    'skills', coalesce((select jsonb_agg(jsonb_build_object('skill', q.skill, 'by', q.by, 'turns', q.n) order by q.skill, q.by)
                          from (select e.skill, coalesce(s1.output->'route'->'skills'->>'by', 'owner') as by, count(*) as n
                                  from s1 cross join lateral jsonb_array_elements_text(
                                         case when jsonb_typeof(s1.output->'skills') = 'array' then s1.output->'skills' else '[]'::jsonb end) as e(skill)
                                 group by 1, 2) q), '[]'::jsonb)
  ) into out;
  return out;
end $$;

create or replace function admin_private.ask_runner_turns(p_since timestamptz, p_limit integer)
returns table (id uuid, workspace_id uuid, created_at timestamptz, lane text, run_state text, run_error text, steps bigint, cost_usd numeric)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_since is null or p_since < now() - interval '90 days' then
    raise exception 'ask_runner_turns: since must be within the last 90 days';
  end if;
  return query
    select k.id, k.workspace_id, k.created_at,
           coalesce((select s.output->>'lane' from public.ask_steps s where s.turn_id = k.id and s.step_no = 1), 'unknown'),
           k.run_state, k.run_error,
           (select count(*) from public.ask_steps s where s.turn_id = k.id)::bigint,
           (select sum(v.cost_usd) from public.vendor_calls v where v.feature = 'ask' and v.action_id = k.id)::numeric
      from public.ask_turns k
     where k.run_state is not null and k.created_at >= p_since
     order by k.created_at desc, k.id
     limit greatest(1, least(coalesce(p_limit, 50), 200));
end $$;

create or replace function admin_private.ask_turn_trail(p_turn uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  out jsonb;
begin
  select jsonb_build_object(
    'turn', jsonb_build_object('id', k.id, 'workspace_id', k.workspace_id, 'run_state', k.run_state, 'run_error', k.run_error, 'created_at', k.created_at),
    'steps', coalesce((select jsonb_agg(jsonb_build_object(
                         'step_no', s.step_no, 'kind', s.kind, 'status', s.status, 'outcome', s.outcome, 'attempt', s.attempt,
                         'visible', s.visible, 'output', s.output, 'created_at', s.created_at, 'started_at', s.started_at,
                         'finished_at', s.finished_at) order by s.step_no)
                         from public.ask_steps s where s.turn_id = k.id), '[]'::jsonb),
    'calls', coalesce((select jsonb_agg(jsonb_build_object(
                         'vendor', v.vendor, 'endpoint', v.endpoint, 'model_requested', v.model_requested, 'model', v.model,
                         'vendor_request_id', v.vendor_request_id, 'status', v.status, 'input_tokens', v.input_tokens,
                         'output_tokens', v.output_tokens, 'cost_usd', v.cost_usd, 'cost_source', v.cost_source, 'meta', v.meta,
                         'created_at', v.created_at) order by v.created_at, v.id)
                         from public.vendor_calls v where v.feature = 'ask' and v.action_id = k.id), '[]'::jsonb)
  ) into out
    from public.ask_turns k
   where k.id = p_turn and k.run_state is not null;
  return out;
end $$;

revoke all on function admin_private.ask_runner_days(timestamptz) from public;
revoke all on function admin_private.ask_runner_routing(timestamptz) from public;
revoke all on function admin_private.ask_runner_turns(timestamptz, integer) from public;
revoke all on function admin_private.ask_turn_trail(uuid) from public;

do $$
declare
  who text;
begin
  foreach who in array array['anon', 'authenticated', 'service_role', 'cvl_dashboard', 'cvl_cron'] loop
    if exists (select 1 from pg_roles where rolname = who) then
      execute format('revoke all on function admin_private.ask_runner_days(timestamptz) from %I', who);
      execute format('revoke all on function admin_private.ask_runner_routing(timestamptz) from %I', who);
      execute format('revoke all on function admin_private.ask_runner_turns(timestamptz, integer) from %I', who);
      execute format('revoke all on function admin_private.ask_turn_trail(uuid) from %I', who);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant execute on function admin_private.ask_runner_days(timestamptz) to cvl_admin;
    grant execute on function admin_private.ask_runner_routing(timestamptz) to cvl_admin;
    grant execute on function admin_private.ask_runner_turns(timestamptz, integer) to cvl_admin;
    grant execute on function admin_private.ask_turn_trail(uuid) to cvl_admin;
  end if;
end $$;
