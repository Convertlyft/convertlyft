create table if not exists public.runtime_flags (
  name        text primary key check (name ~ '^[a-z][a-z0-9_]{1,62}$'),
  enabled     boolean not null default false,
  changed_at  timestamptz not null default now(),
  changed_by  text not null default session_user check (length(changed_by) between 1 and 200),
  audit_id    uuid
);
alter table public.runtime_flags enable row level security;
revoke all on table public.runtime_flags from public;

create or replace function public.runtime_flags_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.changed_at := now();
  if new.audit_id is not distinct from old.audit_id then
    new.audit_id := null;
    if new.changed_by is not distinct from old.changed_by then
      new.changed_by := session_user;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.runtime_flags_stamp() from public;
drop trigger if exists runtime_flags_stamp on public.runtime_flags;
create trigger runtime_flags_stamp before update on public.runtime_flags
  for each row execute function public.runtime_flags_stamp();

do $g$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.runtime_flags from anon, authenticated;
    revoke all on function public.runtime_flags_stamp() from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select, insert, update on table public.runtime_flags to cvl_admin;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.runtime_flags to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select on table public.runtime_flags to cvl_cron;
  end if;
end $g$;
