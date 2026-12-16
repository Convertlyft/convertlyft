set local lock_timeout = '3s';
set local statement_timeout = '30s';

create table if not exists erase_owed (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('replay_storage', 'auth_user')),
  subject     jsonb not null,
  audit_id    uuid not null,
  created_at  timestamptz not null default now(),
  attempts    int not null default 0,
  last_error  text,
  done_at     timestamptz
);
create index if not exists erase_owed_undone_idx on erase_owed (created_at) where done_at is null;
create index if not exists erase_owed_audit_idx on erase_owed (audit_id);

alter table erase_owed enable row level security;

do $$
begin
  revoke all on erase_owed from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on erase_owed from cvl_cron;
    grant select, update (attempts, last_error, done_at) on erase_owed to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on erase_owed from cvl_eraser;
    grant select (id, attempts), insert (kind, subject, audit_id), update (attempts, last_error, done_at) on erase_owed to cvl_eraser;
  end if;
end $$;
