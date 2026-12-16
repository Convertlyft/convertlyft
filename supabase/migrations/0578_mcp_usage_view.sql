set local lock_timeout = '3s';

alter table api_audit add column if not exists outcome text;
alter table api_audit add column if not exists answer_tokens integer;
alter table api_audit add column if not exists fields_used boolean;
alter table api_audit add column if not exists run_ms integer;
alter table api_audit add column if not exists client_name text;
alter table api_audit add column if not exists client_version text;
alter table api_audit add column if not exists traffic text;

alter table api_audit drop constraint if exists api_audit_outcome_check;
alter table api_audit add constraint api_audit_outcome_check check (outcome in (
  'ok', 'invalid_arguments', 'unknown_tool', 'refused', 'busy', 'timeout', 'too_large', 'bad_fields', 'failed',
  'scope', 'not_executed')) not valid;
alter table api_audit drop constraint if exists api_audit_mcp_numbers_check;
alter table api_audit add constraint api_audit_mcp_numbers_check
  check (coalesce(answer_tokens, 0) >= 0 and coalesce(run_ms, 0) >= 0) not valid;
alter table api_audit drop constraint if exists api_audit_client_check;
alter table api_audit add constraint api_audit_client_check
  check (length(client_name) <= 64 and length(client_version) <= 32) not valid;
alter table api_audit drop constraint if exists api_audit_traffic_check;
alter table api_audit add constraint api_audit_traffic_check
  check (traffic in ('outsider', 'internal', 'ask_step', 'unknown')) not valid;

alter table api_tokens add column if not exists mcp_client_name text;
alter table api_tokens add column if not exists mcp_client_version text;
alter table api_tokens drop constraint if exists api_tokens_mcp_client_check;
alter table api_tokens add constraint api_tokens_mcp_client_check
  check (length(mcp_client_name) <= 64 and length(mcp_client_version) <= 32);

create or replace function api_audit_stamp_client()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  t record;
begin
  if new.credential like 'pat:%' then
    select k.client_id, k.ask_step_id, k.created_by, k.mcp_client_name, k.mcp_client_version
      into t
      from api_tokens k
     where k.token_id = substr(new.credential, 5);
    if found then
      if new.client_id is null then new.client_id := t.client_id; end if;
      if new.client_name is null then
        new.client_name := t.mcp_client_name;
        new.client_version := t.mcp_client_version;
      end if;
      if new.traffic is null then
        new.traffic := case when t.ask_step_id is not null then 'ask_step'
                            when public.is_internal_account(t.created_by) then 'internal'
                            else 'outsider' end;
      end if;
    end if;
  end if;
  if new.traffic is null then new.traffic := 'unknown'; end if;
  return new;
end $$;
revoke all on function api_audit_stamp_client() from public;

update api_audit a
   set traffic = case when k.ask_step_id is not null then 'ask_step'
                      when public.is_internal_account(k.created_by) then 'internal'
                      else 'outsider' end
  from api_tokens k
 where a.traffic is null and a.credential = 'pat:' || k.token_id;
update api_audit set traffic = 'unknown' where traffic is null;

create table if not exists mcp_door_daily (
  day    date not null,
  kind   text not null check (kind in ('refused', 'served')),
  reason text not null,
  tool   text not null default '',
  calls  bigint not null check (calls >= 1),
  primary key (day, kind, reason, tool),
  check (
    (kind = 'refused' and tool = '' and reason in (
      'no_credential', 'token_malformed', 'token_unknown', 'token_in_query', 'credential_kind_not_accepted',
      'resource_mismatch', 'other'))
    or (kind = 'served' and tool = '' and reason in ('anon_initialize', 'anon_tools_list'))
    or (kind = 'served' and reason = 'anon_public_tool' and tool in (
      'cvl_public_seo_scan', 'cvl_public_seo_scan_result', 'cvl_public_agent_readiness', 'cvl_docs_search')))
);
alter table mcp_door_daily enable row level security;

alter table api_audit_daily add column if not exists outcome text;
alter table api_audit_daily add column if not exists traffic text;
alter table api_audit_daily add column if not exists answer_tokens_sum bigint not null default 0;
alter table api_audit_daily add column if not exists answer_tokens_max integer;
alter table api_audit_daily add column if not exists run_ms_sum bigint not null default 0;
alter table api_audit_daily add column if not exists run_ms_max integer;
alter table api_audit_daily add column if not exists fields_used_calls bigint not null default 0;

update api_audit_daily d
   set traffic = case when k.ask_step_id is not null then 'ask_step'
                      when public.is_internal_account(k.created_by) then 'internal'
                      else 'outsider' end
  from api_tokens k
 where d.traffic is null and d.credential = 'pat:' || k.token_id;
update api_audit_daily set traffic = 'unknown' where traffic is null;

drop index if exists api_audit_daily_key;
create unique index if not exists api_audit_daily_key on api_audit_daily
  (day, workspace_id, credential, surface, operation, status, consumer, client_id, outcome, traffic) nulls not distinct;

create or replace function api_audit_rollup(p_keep_days integer default 90)
returns table (days_rolled integer, rows_pruned bigint)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today  date := (now() at time zone 'UTC')::date;
  v_from   date;
  v_cutoff date;
  v_days   integer := 0;
  v_pruned bigint := 0;
begin
  if p_keep_days is null or p_keep_days < 1 then
    raise exception 'api_audit_rollup: p_keep_days must be at least 1, got %', p_keep_days;
  end if;

  select coalesce(max(day), (select min((at at time zone 'UTC')::date) from api_audit))
    into v_from from api_audit_daily;

  if v_from is not null and v_from < v_today then
    delete from api_audit_daily where day >= v_from and day < v_today;
    insert into api_audit_daily
      (day, workspace_id, credential, surface, operation, status, consumer, client_id, outcome, traffic,
       calls, duration_ms_sum, duration_ms_max, answer_tokens_sum, answer_tokens_max, run_ms_sum, run_ms_max,
       fields_used_calls)
    select (a.at at time zone 'UTC')::date, a.workspace_id, a.credential, a.surface, a.operation,
           a.status, a.consumer, a.client_id, a.outcome, a.traffic, count(*), sum(a.duration_ms), max(a.duration_ms),
           coalesce(sum(a.answer_tokens), 0), max(a.answer_tokens), coalesce(sum(a.run_ms), 0), max(a.run_ms),
           count(*) filter (where a.fields_used)
      from api_audit a
     where a.at >= (v_from::timestamp at time zone 'UTC')
       and a.at < (v_today::timestamp at time zone 'UTC')
       and (a.workspace_id is null or exists (select 1 from workspaces w where w.id = a.workspace_id))
     group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10;
    v_days := v_today - v_from;
  end if;

  select case when max(day) is null then null else least(v_today - p_keep_days, max(day) + 1) end
    into v_cutoff from api_audit_daily;
  if v_cutoff is not null then
    delete from api_audit where at < (v_cutoff::timestamp at time zone 'UTC');
    get diagnostics v_pruned = row_count;
  end if;

  return query select v_days, v_pruned;
end $$;
revoke all on function api_audit_rollup(integer) from public;

create table if not exists mcp_tool_changes (
  id          uuid primary key default gen_random_uuid(),
  tool        text not null check (tool ~ '^[a-z][a-z0-9_]{1,79}$'),
  kind        text not null check (kind in (
    'description', 'schema', 'default_limit', 'paging', 'merged', 'hidden', 'removed')),
  why         text not null check (length(why) between 1 and 500),
  signal      text check (signal in (
    'repeats', 'invalid_arguments', 'near_limit', 'fields_use', 'pairs', 'never_called', 'discovery', 'regression')),
  commit_sha  text check (commit_sha ~ '^[0-9a-f]{7,40}$'),
  changed_at  timestamptz not null,
  made_by     uuid not null,
  recorded_at timestamptz not null default now()
);
create index if not exists mcp_tool_changes_changed_idx on mcp_tool_changes (changed_at desc);
alter table mcp_tool_changes enable row level security;

create or replace function mcp_tool_changes_append_only()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'mcp_tool_changes is append-only: a correction is a new row';
end $$;
revoke all on function mcp_tool_changes_append_only() from public;
drop trigger if exists mcp_tool_changes_append_only on mcp_tool_changes;
create trigger mcp_tool_changes_append_only before update or delete on mcp_tool_changes
  for each row execute function mcp_tool_changes_append_only();

create or replace function admin_private.mcp_active(p_since timestamptz, p_traffic text)
returns table (grain text, period date, people bigint, credentials bigint)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  return query
    with calls as (
      select (a.at at time zone 'UTC')::date as day, a.credential, k.created_by
        from public.api_audit a
        left join public.api_tokens k on a.credential = 'pat:' || k.token_id
       where a.surface = 'mcp' and a.at >= p_since and a.status < 400
         and (p_traffic is null or a.traffic = p_traffic))
    select g.grain, g.period, count(distinct c.created_by)::bigint, count(distinct c.credential)::bigint
      from calls c
      cross join lateral (values
        ('day', c.day),
        ('week', date_trunc('week', c.day)::date),
        ('month', date_trunc('month', c.day)::date)) as g (grain, period)
     group by g.grain, g.period;
end $$;

create or replace function admin_private.mcp_repeats(p_since timestamptz, p_traffic text)
returns table (operation text, calls bigint, repeats bigint)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  return query
    with c as (
      select a.operation, a.at,
             lag(a.at) over (partition by a.credential, a.operation, a.args_digest order by a.at) as prev
        from public.api_audit a
       where a.surface = 'mcp' and a.at >= p_since and a.operation like 'tools/call %'
         and (p_traffic is null or a.traffic = p_traffic))
    select c.operation, count(*)::bigint, (count(*) filter (where c.at - c.prev <= interval '5 minutes'))::bigint
      from c
     group by c.operation;
end $$;

create or replace function admin_private.mcp_change_effects(p_days integer)
returns table (change_id uuid, side text, grp text, calls bigint, callers bigint, invalid bigint, refused bigint,
               failed bigint, p50_ms double precision, p95_ms double precision, avg_tokens numeric, repeats bigint)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_days is null or p_days < 1 or p_days > 90 then
    raise exception 'mcp_change_effects: p_days must be 1..90, got %', p_days;
  end if;
  return query
    with ch as (
      select c.id, c.tool, c.changed_at from public.mcp_tool_changes c order by c.changed_at desc limit 50),
    calls as (
      select ch.id, case when a.at < ch.changed_at then 'before' else 'after' end as side,
             case when a.traffic = 'outsider' then 'outsider' else 'internal' end as grp,
             a.credential, a.outcome, a.run_ms, a.answer_tokens, a.at,
             lag(a.at) over (partition by ch.id, a.credential, a.args_digest order by a.at) as prev
        from ch
        join public.api_audit a
          on a.surface = 'mcp' and a.operation = 'tools/call ' || ch.tool
         and a.at >= ch.changed_at - make_interval(days => p_days)
         and a.at < ch.changed_at + make_interval(days => p_days))
    select c.id, c.side, c.grp, count(*)::bigint, count(distinct c.credential)::bigint,
           (count(*) filter (where c.outcome = 'invalid_arguments'))::bigint,
           (count(*) filter (where c.outcome in (
             'invalid_arguments', 'unknown_tool', 'refused', 'too_large', 'bad_fields', 'scope', 'not_executed')))::bigint,
           (count(*) filter (where c.outcome in ('failed', 'busy', 'timeout')))::bigint,
           percentile_cont(0.5) within group (order by c.run_ms),
           percentile_cont(0.95) within group (order by c.run_ms),
           avg(c.answer_tokens),
           (count(*) filter (where c.at - c.prev <= interval '5 minutes'))::bigint
      from calls c
     group by c.id, c.side, c.grp;
end $$;

revoke all on function admin_private.mcp_active(timestamptz, text), admin_private.mcp_repeats(timestamptz, text),
  admin_private.mcp_change_effects(integer) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select (outcome, answer_tokens, fields_used, run_ms, client_name, client_version, traffic)
      on table api_audit to cvl_admin;
    grant select (created_at) on table oauth_clients to cvl_admin;
    grant select (ask_step_id) on table api_tokens to cvl_admin;
    grant select on table mcp_door_daily to cvl_admin;
    grant select, insert on table mcp_tool_changes to cvl_admin;
    grant execute on function admin_private.mcp_active(timestamptz, text), admin_private.mcp_repeats(timestamptz, text),
      admin_private.mcp_change_effects(integer) to cvl_admin;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table mcp_door_daily, mcp_tool_changes from public, anon, authenticated;
    revoke all on function mcp_tool_changes_append_only(),
      admin_private.mcp_active(timestamptz, text), admin_private.mcp_repeats(timestamptz, text),
      admin_private.mcp_change_effects(integer) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on table mcp_door_daily, mcp_tool_changes from service_role;
    revoke all on function mcp_tool_changes_append_only(),
      admin_private.mcp_active(timestamptz, text), admin_private.mcp_repeats(timestamptz, text),
      admin_private.mcp_change_effects(integer) from service_role;
  end if;
end $$;
