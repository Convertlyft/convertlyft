set lock_timeout = '3s';
set statement_timeout = '60s';

create or replace function public.workspaces_default_name_is_site() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  host text;
begin
  if new.name = 'My workspace' and coalesce(btrim(new.site_url), '') <> '' then
    host := lower(substring(btrim(new.site_url) from '^(?:[A-Za-z][A-Za-z0-9+.-]*://)?(?:[^/@]*@)?(?:www\.)?([^/:?#\s]+)'));
    if host is not null and host <> '' and char_length(host) <= 253 then
      new.name := host;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.workspaces_default_name_is_site() from public;
do $$
begin
  revoke all on function public.workspaces_default_name_is_site() from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $m$
begin
  if not exists (select 1 from pg_trigger where tgname = 'workspaces_default_name_is_site_trg' and not tgisinternal) then
    create trigger workspaces_default_name_is_site_trg
      before insert or update of site_url on public.workspaces
      for each row execute function public.workspaces_default_name_is_site();
  end if;
end $m$;

drop trigger if exists admin_registry_workspace_upsert on public.workspaces;
create trigger admin_registry_workspace_upsert after insert on public.workspaces
  for each row execute function public.admin_registry_workspace();
drop trigger if exists admin_registry_workspace_update on public.workspaces;
create trigger admin_registry_workspace_update after update on public.workspaces
  for each row when (old.name is distinct from new.name or old.billing_account_id is distinct from new.billing_account_id)
  execute function public.admin_registry_workspace();

update public.workspaces set site_url = site_url
 where name = 'My workspace' and coalesce(btrim(site_url), '') <> '';
