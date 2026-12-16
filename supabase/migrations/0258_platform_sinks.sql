create table if not exists platform_errors (
  fingerprint  text primary key check (fingerprint ~ '^[0-9a-f]{32}$'),
  service      text not null check (length(service) between 1 and 60),
  kind         text not null check (kind in ('handled', 'uncaughtException', 'unhandledRejection')),
  type         text not null check (length(type) between 1 and 80),
  message      text not null check (length(message) <= 500),
  top_frame    text check (length(top_frame) <= 300),
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  count        bigint not null default 1 check (count >= 1),
  last_context jsonb
);
create index if not exists platform_errors_last_seen_idx on platform_errors (last_seen desc);
alter table platform_errors enable row level security;

create table if not exists email_log (
  id               uuid primary key default gen_random_uuid(),
  sent_at          timestamptz not null default now(),
  lane             text not null check (lane ~ '^[a-z][a-z0-9_]{0,39}$'),
  workspace_id     uuid,
  user_id          uuid,
  recipient_masked text not null check (length(recipient_masked) <= 200),
  resend_id        text unique check (length(resend_id) <= 100),
  idempotency_key  text check (length(idempotency_key) <= 255),
  status           text not null check (status in (
                     'sent', 'failed', 'delivery_delayed', 'delivered',
                     'bounced', 'complained', 'suppressed')),
  error            text check (length(error) <= 500),
  last_event_at    timestamptz
);
create index if not exists email_log_sent_at_idx on email_log (sent_at desc);
create index if not exists email_log_workspace_idx on email_log (workspace_id, sent_at desc);
alter table email_log enable row level security;

create table if not exists email_webhook_events (
  svix_id     text primary key check (length(svix_id) between 1 and 100),
  resend_id   text not null,
  event_type  text not null check (length(event_type) <= 60),
  received_at timestamptz not null default now()
);
alter table email_webhook_events enable row level security;

alter table api_tokens add column if not exists client_id text;
alter table api_audit add column if not exists client_id text;

create or replace function api_audit_stamp_client()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.client_id is null and new.credential like 'pat:%' then
    select t.client_id into new.client_id
      from api_tokens t
     where t.token_id = substr(new.credential, 5);
  end if;
  return new;
end $$;
revoke all on function api_audit_stamp_client() from public;

drop trigger if exists api_audit_stamp_client on api_audit;
create trigger api_audit_stamp_client before insert on api_audit
  for each row execute function api_audit_stamp_client();

create index if not exists api_audit_at_idx on api_audit (at);

create table if not exists api_audit_daily (
  day              date not null,
  workspace_id     uuid references workspaces (id) on delete cascade,
  credential       text not null,
  surface          text not null,
  operation        text not null,
  status           integer not null,
  consumer         text,
  client_id        text,
  calls            bigint not null check (calls >= 1),
  duration_ms_sum  bigint not null,
  duration_ms_max  integer not null
);
create unique index if not exists api_audit_daily_key on api_audit_daily
  (day, workspace_id, credential, surface, operation, status, consumer, client_id) nulls not distinct;
create index if not exists api_audit_daily_workspace_idx on api_audit_daily (workspace_id, day desc);
alter table api_audit_daily enable row level security;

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
      (day, workspace_id, credential, surface, operation, status, consumer, client_id,
       calls, duration_ms_sum, duration_ms_max)
    select (a.at at time zone 'UTC')::date, a.workspace_id, a.credential, a.surface, a.operation,
           a.status, a.consumer, a.client_id, count(*), sum(a.duration_ms), max(a.duration_ms)
      from api_audit a
     where a.at >= (v_from::timestamp at time zone 'UTC')
       and a.at < (v_today::timestamp at time zone 'UTC')
       and (a.workspace_id is null or exists (select 1 from workspaces w where w.id = a.workspace_id))
     group by 1, 2, 3, 4, 5, 6, 7, 8;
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

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant execute on function api_audit_rollup(integer) to cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table platform_errors, email_log, email_webhook_events, api_audit_daily
      from public, anon, authenticated;
    revoke all on function api_audit_stamp_client(), api_audit_rollup(integer)
      from anon, authenticated;
  end if;
end $$;
