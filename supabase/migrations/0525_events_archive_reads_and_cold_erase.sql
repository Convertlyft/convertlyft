set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (workspace_id, month, state, manifest_path, manifest_sha256) on table public.events_archive_months to cvl_cron;
    grant update (rows, manifest_path, manifest_sha256) on table public.events_archive_months to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select (workspace_id, month, state, manifest_path, manifest_sha256) on table public.events_archive_months to cvl_dashboard;
  end if;
end $$;

alter table public.erase_owed drop constraint if exists erase_owed_kind_check;
alter table public.erase_owed add constraint erase_owed_kind_check check (kind in ('replay_storage', 'auth_user', 'events_cold'));
