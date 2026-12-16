alter table admin_users add column if not exists is_system boolean not null default false;
alter table admin_users add column if not exists display_name text check (length(display_name) <= 100);

do $$
begin
  if to_regclass('auth.users') is not null
     and exists (select 1 from auth.users where id = '50bddba6-e05f-4d83-8982-c52f6e20d1bf') then
    raise exception '0307: a GoTrue user carries the system admin id; it must have no sign-in identity';
  end if;
end $$;

insert into admin_users (user_id, email, role, display_name, is_system, created_by)
values ('50bddba6-e05f-4d83-8982-c52f6e20d1bf', 'system@convertlyft.example', 'super_admin', 'System (automatic)', true, null)
on conflict (user_id) do nothing;

create or replace function admin_sessions_refuse_system() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if exists (select 1 from public.admin_users where user_id = new.actor_id and is_system) then
    raise exception 'admin_sessions: % is a system admin and cannot sign in', new.actor_id;
  end if;
  return new;
end $$;

drop trigger if exists admin_sessions_no_system on admin_sessions;
create trigger admin_sessions_no_system before insert or update of actor_id on admin_sessions
  for each row execute function admin_sessions_refuse_system();

revoke all on function admin_sessions_refuse_system() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function admin_sessions_refuse_system() from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function admin_sessions_refuse_system() from service_role';
  end if;
end $$;
