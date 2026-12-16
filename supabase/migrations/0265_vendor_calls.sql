create table if not exists vendor_calls (
  id                bigint generated always as identity primary key,
  created_at        timestamptz not null default now(),
  account_id        uuid,
  workspace_id      uuid,
  vendor            text not null check (vendor in ('openrouter', 'dataforseo', 'typesafe')),
  endpoint          text,
  feature           text not null check (feature <> ''),
  model_requested   text,
  model             text,
  vendor_request_id text,
  status            text not null default 'ok' check (status <> ''),
  input_tokens      integer check (input_tokens is null or input_tokens >= 0),
  output_tokens     integer check (output_tokens is null or output_tokens >= 0),
  cost_usd          numeric(12, 6) check (cost_usd is null or cost_usd >= 0),
  cost_source       text check (cost_source is null or cost_source in ('vendor', 'estimated')),
  meta              jsonb,
  constraint vendor_calls_cost_pair_chk check ((cost_usd is null) = (cost_source is null))
);
comment on table vendor_calls is
  'One row per call to a paid vendor (0265). The row is the credit charge; the daily reconciliation '
  'compares the vendors'' own usage figures with SUM(cost_usd). Append-only, no foreign keys.';

create index if not exists vendor_calls_created_idx on vendor_calls (created_at desc);
create index if not exists vendor_calls_account_idx on vendor_calls (account_id, created_at desc);
create index if not exists vendor_calls_workspace_idx on vendor_calls (workspace_id, created_at desc);
create index if not exists vendor_calls_vendor_idx on vendor_calls (vendor, created_at desc);

alter table vendor_calls enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table vendor_calls from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on table vendor_calls from cvl_local_ro;
    grant select, insert on table vendor_calls to cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table vendor_calls to cvl_dashboard;
  end if;
end $$;

create or replace function vendor_calls_meter_credits() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.account_id is null and new.workspace_id is not null then
    select w.billing_account_id into new.account_id from public.workspaces w where w.id = new.workspace_id;
  end if;
  if new.workspace_id is not null and new.cost_usd is not null and new.cost_usd > 0 then
    perform public.cvl_post_metered_spend(new.workspace_id, public.cvl_credits_for_usd(new.cost_usd, new.account_id), new.feature);
  end if;
  return new;
end $$;

create or replace function vendor_calls_append_only() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'vendor_calls is append-only: a recorded call cannot be changed or deleted'
    using errcode = 'restrict_violation';
end $$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'vendor_calls_meter_credits_trg' and not tgisinternal) then
    create trigger vendor_calls_meter_credits_trg
      before insert on vendor_calls for each row execute function vendor_calls_meter_credits();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'vendor_calls_append_only_trg' and not tgisinternal) then
    create trigger vendor_calls_append_only_trg
      before update or delete on vendor_calls for each row execute function vendor_calls_append_only();
  end if;
end $$;

drop trigger if exists operator_runs_meter_credits_trg on operator_runs;
drop trigger if exists ask_turns_meter_credits_trg on ask_turns;
drop trigger if exists content_drafts_meter_credits_trg on content_drafts;
drop trigger if exists proposals_meter_error_fix_trg on proposals;
drop function if exists cvl_meter_operator_run();
drop function if exists cvl_meter_cost_row();
drop function if exists cvl_meter_error_fix();

create or replace function cvl_meter_audit_pages() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  pages bigint;
begin
  if new.provider is distinct from 'spider' or new.source is distinct from 'app'
     or new.status <> 'done' or old.status = 'done'
     or coalesce(new.counts_against_quota, true) = false then
    return null;
  end if;
  pages := least(
    coalesce((new.summary ->> 'rows')::bigint, 0),
    coalesce((new.summary -> 'run' -> 'config' ->> 'maxPages')::bigint, (new.summary ->> 'rows')::bigint, 0));
  perform public.cvl_post_metered_spend(new.workspace_id, pages, 'crawl-pages');
  return null;
end $$;

create or replace function cvl_platform_day_spend() returns numeric
language sql stable security definer set search_path = '' as $$
  select greatest(
    coalesce((select sum(cost_usd) from public.operator_runs where run_date = (now() at time zone 'UTC')::date), 0)
      + coalesce((select sum(cost_usd) from public.ask_turns where created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'), 0)
      + coalesce((select sum(cost_usd) from public.content_drafts where created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'), 0)
      + coalesce((select sum((detail ->> 'cost_usd')::numeric) from public.proposals
                   where detail ->> 'source' = 'error_fix' and jsonb_typeof(detail -> 'cost_usd') = 'number'
                     and created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'), 0),
    coalesce((select sum(cost_usd) from public.vendor_calls
               where created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'), 0)
  )
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.vendor_calls_meter_credits()',
    'public.vendor_calls_append_only()'
  ] loop
    execute format('revoke execute on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon, authenticated', fn);
    end if;
  end loop;
end $$;
