create table if not exists admin_hourly (
  workspace_id  uuid not null,
  hour          timestamptz not null,
  events        bigint not null check (events >= 1),
  sessions      integer not null check (sessions >= 0),
  visitors      integer not null check (visitors >= 0),
  session_ids   bigint[],
  sessions_cut  boolean not null default false,
  visitor_ids   bigint[],
  visitors_cut  boolean not null default false,
  updated_at    timestamptz not null default now(),
  primary key (workspace_id, hour)
);
create index if not exists admin_hourly_hour_idx on admin_hourly (hour);

create table if not exists admin_reporting_state (
  id               smallint primary key check (id = 1),
  hourly_wm        timestamptz,
  pass_at          timestamptz,
  backfilled_at    timestamptz,
  backfill_detail  jsonb
);

create table if not exists admin_workspace_lifetime (
  workspace_id  uuid primary key,
  events_base   bigint not null default 0 check (events_base >= 0),
  events        bigint not null default 0 check (events >= 0),
  first_hour    timestamptz,
  last_hour     timestamptz,
  updated_at    timestamptz not null default now()
);

create table if not exists admin_platform_counters (
  metric      text primary key check (metric in ('events', 'signups')),
  value       bigint not null default 0 check (value >= 0),
  updated_at  timestamptz not null default now()
);
insert into admin_platform_counters (metric) values ('events'), ('signups') on conflict do nothing;

create table if not exists admin_entity_registry (
  kind                text not null check (kind in ('workspace', 'billing_account', 'user')),
  entity_id           uuid not null,
  billing_account_id  uuid,
  owner_user_id       uuid,
  created_at          timestamptz,
  deleted_at          timestamptz,
  deleted_reason      text check (deleted_reason in ('deleted', 'provision_rollback')),
  label               text check (length(label) <= 200),
  registered_at       timestamptz not null default now(),
  primary key (kind, entity_id)
);

create or replace function admin_registry_workspace() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_rollback boolean;
begin
  if tg_op = 'DELETE' then
    v_rollback := old.created_at > now() - interval '10 minutes'
      and (old.billing_account_id is null
           or not exists (select 1 from workspace_members m where m.workspace_id = old.id));
    insert into admin_entity_registry (kind, entity_id, billing_account_id, created_at)
    values ('workspace', old.id, old.billing_account_id, old.created_at)
    on conflict (kind, entity_id) do nothing;
    update admin_entity_registry
       set deleted_at = now(),
           deleted_reason = case when v_rollback then 'provision_rollback' else 'deleted' end,
           label = case when v_rollback then 'Provision rolled back ' else 'Deleted site ' end || left(old.id::text, 8),
           billing_account_id = coalesce(old.billing_account_id, billing_account_id)
     where kind = 'workspace' and entity_id = old.id;
    return old;
  end if;
  insert into admin_entity_registry (kind, entity_id, billing_account_id, owner_user_id, created_at, label)
  values ('workspace', new.id, new.billing_account_id,
          (select a.owner_user_id from billing_accounts a where a.id = new.billing_account_id),
          new.created_at, left(new.name, 200))
  on conflict (kind, entity_id) do update
     set billing_account_id = excluded.billing_account_id, owner_user_id = excluded.owner_user_id, label = excluded.label
   where admin_entity_registry.deleted_at is null;
  return null;
end $$;

create or replace function admin_registry_billing_account() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    insert into admin_entity_registry (kind, entity_id, owner_user_id, created_at)
    values ('billing_account', old.id, old.owner_user_id, old.created_at)
    on conflict (kind, entity_id) do nothing;
    update admin_entity_registry
       set deleted_at = now(), deleted_reason = 'deleted', label = 'Deleted account ' || left(old.id::text, 8)
     where kind = 'billing_account' and entity_id = old.id;
    return old;
  end if;
  insert into admin_entity_registry (kind, entity_id, owner_user_id, created_at)
  values ('billing_account', new.id, new.owner_user_id, new.created_at)
  on conflict (kind, entity_id) do update set owner_user_id = excluded.owner_user_id
   where admin_entity_registry.deleted_at is null;
  update admin_entity_registry set owner_user_id = new.owner_user_id
   where kind = 'workspace' and billing_account_id = new.id and deleted_at is null;
  return null;
end $$;

drop trigger if exists admin_registry_workspace_upsert on workspaces;
create trigger admin_registry_workspace_upsert after insert or update of name, billing_account_id on workspaces
  for each row execute function admin_registry_workspace();
drop trigger if exists admin_registry_workspace_delete on workspaces;
create trigger admin_registry_workspace_delete before delete on workspaces
  for each row execute function admin_registry_workspace();
drop trigger if exists admin_registry_billing_account_upsert on billing_accounts;
create trigger admin_registry_billing_account_upsert after insert or update of owner_user_id on billing_accounts
  for each row execute function admin_registry_billing_account();
drop trigger if exists admin_registry_billing_account_delete on billing_accounts;
create trigger admin_registry_billing_account_delete before delete on billing_accounts
  for each row execute function admin_registry_billing_account();

create or replace function admin_sync_people() returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_new integer;
begin
  insert into admin_entity_registry (kind, entity_id, created_at)
  select 'user', u.id, u.created_at from auth.users u
  on conflict (kind, entity_id) do nothing;
  get diagnostics v_new = row_count;
  update admin_entity_registry r
     set deleted_at = now(), deleted_reason = 'deleted', label = 'Deleted person ' || left(r.entity_id::text, 8)
   where r.kind = 'user' and r.deleted_at is null
     and not exists (select 1 from auth.users u where u.id = r.entity_id);
  update admin_platform_counters
     set value = (select count(*) from admin_entity_registry where kind = 'user'), updated_at = now()
   where metric = 'signups';
  return v_new;
end $$;

create table if not exists admin_cost_daily (
  day           date not null,
  workspace_id  uuid not null,
  lane          text not null check (length(lane) <= 80),
  usd           numeric(14, 6) not null,
  primary key (day, workspace_id, lane)
);

create or replace function admin_cost_add(p_ws uuid, p_lane text, p_usd numeric) returns void
language sql security definer set search_path = public, pg_temp
as $$
  insert into admin_cost_daily (day, workspace_id, lane, usd)
  select (now() at time zone 'UTC')::date, p_ws, left(p_lane, 80), p_usd
   where p_ws is not null and p_usd is not null and p_usd <> 0
  on conflict (day, workspace_id, lane) do update set usd = admin_cost_daily.usd + excluded.usd
$$;

create or replace function admin_cost_operator_run() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform admin_cost_add(new.workspace_id, 'run:' || new.run_type,
    coalesce(new.cost_usd, 0) - coalesce(case when tg_op = 'UPDATE' then old.cost_usd end, 0));
  return null;
end $$;

create or replace function admin_cost_row() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform admin_cost_add(new.workspace_id, tg_argv[0],
    coalesce(new.cost_usd, 0) - coalesce(case when tg_op = 'UPDATE' then old.cost_usd end, 0));
  return null;
end $$;

create or replace function admin_cost_error_fix() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  now_usd numeric := case when jsonb_typeof(new.detail -> 'cost_usd') = 'number' then (new.detail ->> 'cost_usd')::numeric else 0 end;
  was_usd numeric := 0;
begin
  if coalesce(new.detail ->> 'source', '') <> 'error_fix' then
    return null;
  end if;
  if tg_op = 'UPDATE' and jsonb_typeof(old.detail -> 'cost_usd') = 'number' then
    was_usd := (old.detail ->> 'cost_usd')::numeric;
  end if;
  perform admin_cost_add(new.workspace_id, 'error-fix-draft', now_usd - was_usd);
  return null;
end $$;

do $$
begin
  if not exists (select 1 from admin_cost_daily)
     and not exists (select 1 from pg_trigger where tgname = 'admin_cost_operator_runs_trg') then
    insert into admin_cost_daily (day, workspace_id, lane, usd)
    select day, workspace_id, lane, sum(usd) from (
      select run_date as day, workspace_id, 'run:' || run_type as lane, cost_usd as usd
        from operator_runs where cost_usd <> 0
      union all
      select (created_at at time zone 'UTC')::date, workspace_id, 'ask', cost_usd
        from ask_turns where cost_usd is not null and cost_usd <> 0
      union all
      select (created_at at time zone 'UTC')::date, workspace_id, 'content-draft', cost_usd
        from content_drafts where cost_usd <> 0
      union all
      select (created_at at time zone 'UTC')::date, workspace_id, 'error-fix-draft', (detail ->> 'cost_usd')::numeric
        from proposals where detail ->> 'source' = 'error_fix' and jsonb_typeof(detail -> 'cost_usd') = 'number'
    ) c
    group by day, workspace_id, lane
    having sum(usd) <> 0;
  end if;
end $$;

drop trigger if exists admin_cost_operator_runs_trg on operator_runs;
create trigger admin_cost_operator_runs_trg after insert or update of cost_usd on operator_runs
  for each row execute function admin_cost_operator_run();
drop trigger if exists admin_cost_ask_turns_trg on ask_turns;
create trigger admin_cost_ask_turns_trg after insert or update of cost_usd on ask_turns
  for each row execute function admin_cost_row('ask');
drop trigger if exists admin_cost_content_drafts_trg on content_drafts;
create trigger admin_cost_content_drafts_trg after insert or update of cost_usd on content_drafts
  for each row execute function admin_cost_row('content-draft');
drop trigger if exists admin_cost_proposals_trg on proposals;
create trigger admin_cost_proposals_trg after insert or update of detail on proposals
  for each row execute function admin_cost_error_fix();

insert into admin_entity_registry (kind, entity_id, owner_user_id, created_at)
select 'billing_account', a.id, a.owner_user_id, a.created_at from billing_accounts a
on conflict (kind, entity_id) do nothing;
insert into admin_entity_registry (kind, entity_id, billing_account_id, owner_user_id, created_at, label)
select 'workspace', w.id, w.billing_account_id, a.owner_user_id, w.created_at, left(w.name, 200)
  from workspaces w left join billing_accounts a on a.id = w.billing_account_id
on conflict (kind, entity_id) do nothing;
select admin_sync_people();

create table if not exists admin_account_tags (
  user_id  uuid primary key,
  kind     text not null check (kind in ('internal', 'external', 'test', 'partner')),
  set_by   uuid not null,
  set_at   timestamptz not null default now(),
  reason   text check (length(reason) <= 500)
);

create table if not exists admin_workspace_overrides (
  workspace_id       uuid primary key,
  treat_as_customer  boolean not null,
  set_by             uuid not null,
  set_at             timestamptz not null default now(),
  reason             text check (length(reason) <= 500)
);

create or replace function public.is_internal_account(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(
    (select t.kind in ('internal', 'test') from public.admin_account_tags t where t.user_id = p_user_id),
    exists (select 1 from corpus.internal_users u where u.user_id = p_user_id))
$$;

create table if not exists payments (
  id                       uuid primary key default gen_random_uuid(),
  billing_account_id       uuid references billing_accounts (id),
  workspace_id             uuid,
  stripe_event_id          text not null unique check (length(stripe_event_id) <= 255),
  stripe_checkout_session  text check (length(stripe_checkout_session) <= 255),
  stripe_payment_intent    text check (length(stripe_payment_intent) <= 255),
  stripe_invoice           text check (length(stripe_invoice) <= 255),
  stripe_subscription      text check (length(stripe_subscription) <= 255),
  stripe_customer          text check (length(stripe_customer) <= 255),
  kind                     text not null check (kind in ('plan', 'topup')),
  plan                     text,
  plan_interval            text check (plan_interval in ('month', 'year')),
  credits                  bigint not null default 0 check (credits >= 0),
  subtotal_cents           bigint check (subtotal_cents >= 0),
  discount_cents           bigint check (discount_cents >= 0),
  total_cents              bigint not null check (total_cents >= 0),
  currency                 text not null check (currency ~ '^[a-z]{3}$'),
  livemode                 boolean not null,
  refunded_cents           bigint not null default 0 check (refunded_cents >= 0),
  disputed                 boolean not null default false,
  dispute_status           text check (length(dispute_status) <= 40),
  paid_at                  timestamptz not null default now()
);
create index if not exists payments_account_idx on payments (billing_account_id, paid_at desc);
create unique index if not exists payments_payment_intent_key on payments (stripe_payment_intent) where stripe_payment_intent is not null;

create table if not exists stripe_money_events (
  event_id            text primary key check (length(event_id) between 1 and 255),
  event_type          text not null check (length(event_type) <= 128),
  billing_account_id  uuid,
  workspace_id        uuid,
  payment_id          uuid,
  payment_intent      text check (length(payment_intent) <= 255),
  charge              text check (length(charge) <= 255),
  dispute             text check (length(dispute) <= 255),
  amount_cents        bigint,
  currency            text check (currency ~ '^[a-z]{3}$'),
  status              text check (length(status) <= 40),
  livemode            boolean,
  received_at         timestamptz not null default now()
);
create index if not exists stripe_money_events_account_idx on stripe_money_events (billing_account_id, received_at desc);

create or replace function stripe_money_events_append_only() returns trigger
language plpgsql set search_path = pg_catalog, public
as $$
begin
  raise exception 'stripe_money_events is append-only: % refused', tg_op using errcode = 'restrict_violation';
end $$;
drop trigger if exists stripe_money_events_append_only_trg on stripe_money_events;
create trigger stripe_money_events_append_only_trg before update or delete on stripe_money_events
  for each row execute function stripe_money_events_append_only();
drop trigger if exists stripe_money_events_no_truncate on stripe_money_events;
create trigger stripe_money_events_no_truncate before truncate on stripe_money_events
  for each statement execute function stripe_money_events_append_only();

create table if not exists admin_money_proposals (
  id                  uuid primary key default gen_random_uuid(),
  money_event_id      text not null unique references stripe_money_events (event_id),
  billing_account_id  uuid,
  workspace_id        uuid,
  payment_id          uuid,
  kind                text not null check (kind in ('clawback', 'downgrade', 'review')),
  prefill             jsonb not null default '{}'::jsonb,
  status              text not null default 'open' check (status in ('open', 'confirmed', 'dismissed')),
  alert_status        text not null default 'pending' check (alert_status in ('pending', 'sent')),
  alerted_at          timestamptz,
  decided_by          uuid,
  decided_at          timestamptz,
  decision_reason     text check (length(decision_reason) <= 1000),
  decision_result     jsonb,
  created_at          timestamptz not null default now()
);
create index if not exists admin_money_proposals_open_idx on admin_money_proposals (created_at desc) where status = 'open';

create table if not exists admin_fixed_costs (
  id              uuid primary key default gen_random_uuid(),
  vendor          text not null check (length(vendor) between 1 and 80),
  description     text check (length(description) <= 300),
  amount          numeric(12, 2) not null check (amount > 0),
  currency        text not null check (currency ~ '^[A-Z]{3}$'),
  cadence         text not null check (cadence in ('month', 'year', 'one_off')),
  effective_from  date not null,
  effective_to    date,
  entered_by      uuid not null,
  entered_at      timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from)
);

create table if not exists admin_settings (
  key     text primary key check (key in ('paid_plans_opened_on')),
  value   text not null check (length(value) <= 100),
  set_by  uuid not null,
  set_at  timestamptz not null default now(),
  reason  text check (length(reason) <= 500)
);

create or replace function admin_hourly_upsert(p_src text, p_from timestamptz, p_to timestamptz)
returns bigint
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_rows bigint;
begin
  execute format($q$
    insert into admin_hourly as t (workspace_id, hour, events, sessions, visitors,
                                   session_ids, sessions_cut, visitor_ids, visitors_cut, updated_at)
    select workspace_id,
           date_trunc('hour', received_at at time zone 'UTC') at time zone 'UTC',
           count(*),
           count(distinct session_id),
           count(distinct visitor_id),
           (array_agg(distinct hashtextextended(session_id, 0) order by hashtextextended(session_id, 0))
              filter (where session_id is not null))[1:4096],
           count(distinct session_id) > 4096,
           (array_agg(distinct hashtextextended(visitor_id::text, 0) order by hashtextextended(visitor_id::text, 0)))[1:4096],
           count(distinct visitor_id) > 4096,
           now()
      from (%s) e
     where received_at >= $1 and received_at < $2
     group by 1, 2
    on conflict (workspace_id, hour) do update set
      events = excluded.events, sessions = excluded.sessions, visitors = excluded.visitors,
      session_ids = excluded.session_ids, sessions_cut = excluded.sessions_cut,
      visitor_ids = excluded.visitor_ids, visitors_cut = excluded.visitors_cut, updated_at = now()
  $q$, p_src) using p_from, p_to;
  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

create or replace function admin_refresh_lifetime(p_ws uuid[]) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  insert into admin_workspace_lifetime as l (workspace_id, events, first_hour, last_hour, updated_at)
  select h.workspace_id, sum(h.events), min(h.hour), max(h.hour), now()
    from admin_hourly h
   where p_ws is null or h.workspace_id = any (p_ws)
   group by h.workspace_id
  on conflict (workspace_id) do update set
    events = l.events_base + excluded.events, first_hour = excluded.first_hour,
    last_hour = excluded.last_hour, updated_at = now();
  update admin_platform_counters
     set value = (select coalesce(sum(events), 0) from admin_workspace_lifetime), updated_at = now()
   where metric = 'events';
end $$;

create or replace function admin_rollup_pass(p_max_hours integer default 48)
returns table (hours_rolled integer, rows_upserted bigint, watermark timestamptz)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_now   timestamptz := now();
  v_wm    timestamptz;
  v_from  timestamptz;
  v_to    timestamptz;
  v_rows  bigint;
  v_ws    uuid[];
begin
  if p_max_hours is null or p_max_hours < 1 then
    raise exception 'admin_rollup_pass: p_max_hours must be at least 1, got %', p_max_hours;
  end if;
  if not pg_try_advisory_xact_lock(hashtext('cvl_admin_reporting')) then
    return query select 0, 0::bigint, null::timestamptz;
    return;
  end if;
  insert into admin_reporting_state (id) values (1) on conflict (id) do nothing;
  select s.hourly_wm into v_wm from admin_reporting_state s where s.id = 1 for update;
  v_from := date_trunc('hour', (coalesce(v_wm, v_now) - interval '5 minutes') at time zone 'UTC') at time zone 'UTC';
  v_to := least(v_now, v_from + make_interval(hours => p_max_hours));
  v_rows := admin_hourly_upsert('select workspace_id, received_at, session_id, visitor_id from public.events_v2', v_from, v_to);
  select array_agg(distinct h.workspace_id) into v_ws from admin_hourly h where h.hour >= v_from and h.hour < v_to;
  if v_ws is not null then
    perform admin_refresh_lifetime(v_ws);
  end if;
  perform admin_sync_people();
  update admin_reporting_state set hourly_wm = v_to, pass_at = v_now where id = 1;
  return query select ceil(extract(epoch from (v_to - v_from)) / 3600)::integer, v_rows, v_to;
end $$;

create or replace function admin_backfill_reporting()
returns table (hours_upserted bigint, detached_partitions integer, workspaces integer,
               events_lifetime bigint, events_from_rollup_day bigint, people bigint)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_cutoff  timestamptz;
  v_src     text := 'select workspace_id, received_at, session_id, visitor_id from public.events_v2';
  v_parts   integer := 0;
  v_rows    bigint;
  v_base    bigint;
  r         record;
begin
  perform pg_advisory_xact_lock(hashtext('cvl_admin_reporting'));
  insert into admin_reporting_state (id) values (1) on conflict (id) do nothing;
  v_cutoff := date_trunc('hour', (now() - interval '5 minutes') at time zone 'UTC') at time zone 'UTC';
  for r in
    select c.oid::regclass::text as rel
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind = 'r' and c.relname ~ '^events_v2_p' and not c.relispartition
       and n.nspname not in ('pg_catalog', 'information_schema', 'partman')
       and (select count(*) from pg_attribute a
             where a.attrelid = c.oid and not a.attisdropped
               and a.attname in ('workspace_id', 'received_at', 'session_id', 'visitor_id')) = 4
     order by 1
  loop
    v_src := v_src || ' union all select workspace_id, received_at, session_id, visitor_id from ' || r.rel;
    v_parts := v_parts + 1;
  end loop;
  v_rows := admin_hourly_upsert(v_src, '-infinity'::timestamptz, v_cutoff);

  with first_raw as (
    select workspace_id, min(hour) as h from admin_hourly group by workspace_id
  ), base as (
    select d.workspace_id, sum(d.n) as n
      from rollup_day d
      left join rollup_state s on s.workspace_id = d.workspace_id
      left join first_raw f on f.workspace_id = d.workspace_id
     where d.grain = 'key'
       and (f.h is null or d.day < (f.h at time zone coalesce(s.tz, 'Asia/Dubai'))::date)
     group by d.workspace_id
  )
  insert into admin_workspace_lifetime as l (workspace_id, events_base, events)
  select workspace_id, n, n from base where n > 0
  on conflict (workspace_id) do update set events_base = excluded.events_base;
  select coalesce(sum(events_base), 0) into v_base from admin_workspace_lifetime;

  perform admin_refresh_lifetime(null);
  update admin_workspace_lifetime set events = events_base
   where not exists (select 1 from admin_hourly h where h.workspace_id = admin_workspace_lifetime.workspace_id);
  update admin_platform_counters
     set value = (select coalesce(sum(events), 0) from admin_workspace_lifetime), updated_at = now()
   where metric = 'events';
  perform admin_sync_people();
  update admin_reporting_state
     set hourly_wm = coalesce(hourly_wm, v_cutoff), backfilled_at = now(),
         backfill_detail = jsonb_build_object('hours_upserted', v_rows, 'detached_partitions', v_parts,
                                              'events_from_rollup_day', v_base, 'cutoff', v_cutoff)
   where id = 1;
  return query
    select v_rows, v_parts, (select count(*)::integer from admin_workspace_lifetime),
           (select value from admin_platform_counters where metric = 'events'), v_base,
           (select value from admin_platform_counters where metric = 'signups');
end $$;

create schema if not exists admin_private;
create or replace function admin_private.auth_people()
returns table (id uuid, email text, created_at timestamptz, last_sign_in_at timestamptz, providers text[])
language sql
stable
security definer
set search_path = ''
as $$
  select u.id, u.email::text, u.created_at, u.last_sign_in_at,
         array(select jsonb_array_elements_text(
                 case when jsonb_typeof(u.raw_app_meta_data -> 'providers') = 'array'
                      then u.raw_app_meta_data -> 'providers' else '[]'::jsonb end))
    from auth.users u
$$;

create or replace function admin_private.platform_errors_since(p_since timestamptz)
returns table (fingerprints bigint, occurrences_seen bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  return query select count(*)::bigint, coalesce(sum(e.count), 0)::bigint
                 from public.platform_errors e where e.last_seen >= p_since;
end $$;

create or replace function admin_private.api_server_errors(p_since date)
returns table (workspace_id uuid, calls bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  return query select d.workspace_id, sum(d.calls)::bigint
                 from public.api_audit_daily d where d.day >= p_since and d.status >= 500
                group by d.workspace_id;
end $$;

create or replace function admin_private.vendor_cost(p_from timestamptz, p_to timestamptz)
returns table (day date, workspace_id uuid, vendor text, feature text, vendor_usd numeric,
               estimated_usd numeric, calls bigint, unpriced_calls bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if to_regclass('public.vendor_calls') is null then
    return;
  end if;
  return query
    select (v.created_at at time zone 'UTC')::date, v.workspace_id, v.vendor, v.feature,
           coalesce(sum(v.cost_usd) filter (where v.cost_source = 'vendor'), 0),
           coalesce(sum(v.cost_usd) filter (where v.cost_source = 'estimated'), 0),
           count(*), count(*) filter (where v.cost_usd is null)
      from public.vendor_calls v
     where v.created_at >= p_from and v.created_at < p_to
     group by 1, 2, 3, 4;
end $$;

create or replace function admin_private.vendor_calls_since() returns timestamptz
language plpgsql stable security definer set search_path = ''
as $$
declare
  v timestamptz;
begin
  if to_regclass('public.vendor_calls') is null then
    return null;
  end if;
  select min(created_at) into v from public.vendor_calls;
  return v;
end $$;

alter table admin_hourly enable row level security;
alter table admin_reporting_state enable row level security;
alter table admin_workspace_lifetime enable row level security;
alter table admin_platform_counters enable row level security;
alter table admin_entity_registry enable row level security;
alter table admin_cost_daily enable row level security;
alter table admin_account_tags enable row level security;
alter table admin_workspace_overrides enable row level security;
alter table payments enable row level security;
alter table stripe_money_events enable row level security;
alter table admin_money_proposals enable row level security;
alter table admin_fixed_costs enable row level security;
alter table admin_settings enable row level security;

do $$
declare
  fn text;
  fns text[] := array[
    'public.admin_registry_workspace()', 'public.admin_registry_billing_account()', 'public.admin_sync_people()',
    'public.admin_cost_add(uuid,text,numeric)', 'public.admin_cost_operator_run()', 'public.admin_cost_row()',
    'public.admin_cost_error_fix()', 'public.stripe_money_events_append_only()',
    'public.admin_hourly_upsert(text,timestamptz,timestamptz)', 'public.admin_refresh_lifetime(uuid[])',
    'public.admin_rollup_pass(integer)', 'public.admin_backfill_reporting()', 'admin_private.auth_people()',
    'admin_private.platform_errors_since(timestamptz)', 'admin_private.api_server_errors(date)',
    'admin_private.vendor_cost(timestamptz,timestamptz)', 'admin_private.vendor_calls_since()'];
begin
  foreach fn in array fns loop
    execute format('revoke all on function %s from public', fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon, authenticated', fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('revoke all on function %s from service_role', fn);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table admin_hourly, admin_reporting_state, admin_workspace_lifetime, admin_platform_counters,
      admin_entity_registry, admin_cost_daily, admin_account_tags, admin_workspace_overrides, payments,
      stripe_money_events, admin_money_proposals, admin_fixed_costs, admin_settings from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on table admin_hourly, admin_reporting_state, admin_workspace_lifetime, admin_platform_counters,
      admin_entity_registry, admin_cost_daily, admin_account_tags, admin_workspace_overrides, payments,
      stripe_money_events, admin_money_proposals, admin_fixed_costs, admin_settings from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant execute on function admin_rollup_pass(integer) to cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table payments, stripe_money_events, admin_money_proposals to cvl_dashboard;
  end if;
end $$;

grant select on table admin_hourly, admin_reporting_state, admin_workspace_lifetime, admin_platform_counters,
  admin_entity_registry, admin_cost_daily, payments, stripe_money_events to cvl_admin;
grant select, insert, update, delete on table admin_account_tags to cvl_admin;
grant select, insert, update on table admin_workspace_overrides to cvl_admin;
grant select on table admin_money_proposals to cvl_admin;
grant update (status, decided_by, decided_at, decision_reason, decision_result) on table admin_money_proposals to cvl_admin;
grant select, insert on table admin_fixed_costs to cvl_admin;
grant update (effective_to) on table admin_fixed_costs to cvl_admin;
grant select, insert, update on table admin_settings to cvl_admin;
grant execute on function public.is_internal_account(uuid) to cvl_admin;
grant execute on function admin_private.auth_people() to cvl_admin;
grant execute on function admin_private.platform_errors_since(timestamptz) to cvl_admin;
grant execute on function admin_private.api_server_errors(date) to cvl_admin;
grant execute on function admin_private.vendor_cost(timestamptz, timestamptz) to cvl_admin;
grant execute on function admin_private.vendor_calls_since() to cvl_admin;
grant select (billing_account_id, created_at, ingest_disabled_at, site_url) on table workspaces to cvl_admin;
grant select (owner_user_id, plan, plan_interval, stripe_subscription_id, created_at) on table billing_accounts to cvl_admin;
grant select (workspace_id, user_id, role, removed_at) on table workspace_members to cvl_admin;
grant select (billing_account_id, workspace_id, entry_type, amount, period, created_at) on table credit_ledger to cvl_admin;
grant select (workspace_id, run_type, run_date, status, cost_usd, error, created_at, finished_at) on table operator_runs to cvl_admin;
grant select (job, ran_at, outcome) on table job_runs to cvl_admin;
grant select (user_id, provider, cohort, signed_up_at) on table signup_attributions to cvl_admin;
