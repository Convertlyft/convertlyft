create or replace function public.admin_users_revoked_end_grants() returns trigger
language plpgsql set search_path = public as $$
begin
  update public.view_as_grants set ended_at = now() where actor_id = new.user_id and ended_at is null;
  update public.amend_grants set ended_at = now() where actor_id = new.user_id and ended_at is null;
  return null;
end $$;

drop trigger if exists admin_users_revoked_end_grants on admin_users;
create trigger admin_users_revoked_end_grants after update of revoked_at on admin_users
  for each row when (old.revoked_at is null and new.revoked_at is not null)
  execute function public.admin_users_revoked_end_grants();

do $$
begin
  execute 'revoke execute on function public.admin_users_revoked_end_grants() from public';
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function public.admin_users_revoked_end_grants() from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke execute on function public.admin_users_revoked_end_grants() from service_role';
  end if;
end $$;
