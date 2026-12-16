create table if not exists ops_alert_incidents (
  id            bigint generated always as identity primary key,
  rule          text not null check (rule ~ '^[a-z][a-z_]{1,59}$'),
  grp           text not null check (length(grp) between 1 and 200),
  dedup_key     text not null check (length(dedup_key) between 1 and 1000),
  opened_at     timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  notified_at   timestamptz,
  escalated_at  timestamptz,
  resolved_at   timestamptz,
  resolution    text check (resolution in ('recovered', 'superseded')),
  detail        jsonb not null default '{}'::jsonb,
  check ((resolved_at is null) = (resolution is null))
);
create unique index if not exists ops_alert_incidents_one_open on ops_alert_incidents (grp) where resolved_at is null;
create index if not exists ops_alert_incidents_opened on ops_alert_incidents (opened_at desc);
alter table ops_alert_incidents enable row level security;

create table if not exists ops_alert_fires (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  rule         text not null check (length(rule) between 1 and 60),
  kind         text not null check (kind in ('open', 'escalate', 'recover', 'event', 'summary')),
  dedup_key    text check (length(dedup_key) <= 1000),
  incident_id  bigint,
  message      text not null check (length(message) <= 4000),
  delivery     text not null check (delivery in ('sent', 'not_connected', 'failed'))
);
create index if not exists ops_alert_fires_at on ops_alert_fires (at desc);
create index if not exists ops_alert_fires_kind_key on ops_alert_fires (kind, dedup_key);
alter table ops_alert_fires enable row level security;

create table if not exists ops_alert_cursors (
  rule        text primary key check (length(rule) between 1 and 60),
  cursor_at   timestamptz not null,
  updated_at  timestamptz not null default now()
);
alter table ops_alert_cursors enable row level security;

create table if not exists ops_alert_settings (
  key     text primary key check (key in ('platform_spend_usd_per_day')),
  value   numeric(12, 2) not null check (value > 0),
  set_by  uuid not null,
  set_at  timestamptz not null default now()
);
alter table ops_alert_settings enable row level security;

create schema if not exists admin_private;
revoke all on schema admin_private from public;

create or replace function admin_private.cron_job_runs()
returns table (jobname text, status text, start_time timestamptz, end_time timestamptz, return_message text)
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if to_regclass('cron.job_run_details') is null or to_regclass('cron.job') is null then
    return;
  end if;
  return query execute
    'select j.jobname::text, d.status::text, d.start_time, d.end_time, left(d.return_message, 200)
       from cron.job_run_details d join cron.job j on j.jobid = d.jobid
      where d.start_time > now() - interval ''192 hours''
      order by d.start_time desc';
end $$;
revoke all on function admin_private.cron_job_runs() from public;

create or replace view admin_private.cron_job_runs_v as
  select jobname, status, start_time, end_time, return_message from admin_private.cron_job_runs();
revoke all on admin_private.cron_job_runs_v from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table ops_alert_incidents, ops_alert_fires, ops_alert_cursors, ops_alert_settings from anon, authenticated';
    execute 'revoke all on sequence ops_alert_incidents_id_seq, ops_alert_fires_id_seq from anon, authenticated';
    execute 'revoke all on function admin_private.cron_job_runs() from anon, authenticated';
    execute 'revoke all on admin_private.cron_job_runs_v from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on table ops_alert_incidents, ops_alert_fires, ops_alert_cursors, ops_alert_settings from service_role';
    execute 'revoke all on sequence ops_alert_incidents_id_seq, ops_alert_fires_id_seq from service_role';
    execute 'revoke all on function admin_private.cron_job_runs() from service_role';
    execute 'revoke all on admin_private.cron_job_runs_v from service_role';
  end if;
end $$;

grant usage on schema admin_private to cvl_admin;
grant select on table ops_alert_incidents, ops_alert_fires, ops_alert_cursors to cvl_admin;
grant select, insert, update, delete on table ops_alert_settings to cvl_admin;
grant select on table job_runs to cvl_admin;
grant execute on function admin_private.cron_job_runs() to cvl_admin;
grant select on admin_private.cron_job_runs_v to cvl_admin;
