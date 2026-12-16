set local lock_timeout = '3s';
set local statement_timeout = '30s';

create table if not exists error_lifecycle_p95 (
  workspace_id uuid primary key references workspaces (id) on delete cascade,
  p95          double precision not null,
  computed_at  timestamptz not null
);

alter table error_lifecycle_p95 enable row level security;

do $$
begin
  revoke all on error_lifecycle_p95 from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on error_lifecycle_p95 from cvl_cron;
    grant select, insert, update on error_lifecycle_p95 to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on error_lifecycle_p95 from cvl_eraser;
    grant select (workspace_id), delete on error_lifecycle_p95 to cvl_eraser;
  end if;
end $$;
