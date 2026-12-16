create table if not exists ops_alert_error_counts (
  at           timestamptz not null,
  fingerprint  text not null check (fingerprint ~ '^[0-9a-f]{32}$'),
  count        bigint not null check (count >= 1),
  primary key (fingerprint, at)
);
create index if not exists ops_alert_error_counts_at on ops_alert_error_counts (at);
alter table ops_alert_error_counts enable row level security;

alter table ops_alert_fires drop constraint if exists ops_alert_fires_delivery_check;
alter table ops_alert_fires add constraint ops_alert_fires_delivery_check
  check (delivery in ('sent', 'not_connected', 'failed', 'recorded'));

do $$
begin
  revoke all on table ops_alert_error_counts from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table ops_alert_error_counts from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on table ops_alert_error_counts from service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    execute 'revoke all on table ops_alert_error_counts from cvl_cron';
  end if;
end $$;
