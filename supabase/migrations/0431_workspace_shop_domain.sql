set lock_timeout = '3s';
set statement_timeout = '30s';

create or replace function public.cvl_workspace_shop_domain(p_workspace uuid)
returns text language sql stable security definer set search_path = '' as $$
  select s.shop_domain
    from public.shopify_shops s
    join public.workspaces w on w.id = s.workspace_id
   where w.billing_account_id = (select x.billing_account_id from public.workspaces x where x.id = p_workspace)
     and s.uninstalled_at is null and s.redacted_at is null
   order by (s.workspace_id = p_workspace) desc, s.installed_at desc
   limit 1
$$;

revoke all on function public.cvl_workspace_shop_domain(uuid) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.cvl_workspace_shop_domain(uuid) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function public.cvl_workspace_shop_domain(uuid) from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function public.cvl_workspace_shop_domain(uuid) to cvl_dashboard;
  end if;
end $$;
