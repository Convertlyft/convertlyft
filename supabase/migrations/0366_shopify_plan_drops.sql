create or replace function public.shopify_plan_drops(p_since timestamptz)
returns table (drop_id text, workspace_id uuid, name text, at timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.id::text, w.id, w.name, a.at
    from public.admin_audit a
    join public.workspaces w on w.billing_account_id::text = a.target_id and w.origin = 'shopify'
   where a.action = 'shopify.plan_set'
     and a.target_type = 'billing_account'
     and a.after ->> 'plan' = 'free'
     and coalesce(a.before ->> 'plan', 'free') <> 'free'
     and a.at >= p_since
   order by a.at
$$;
revoke all on function public.shopify_plan_drops(timestamptz) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.shopify_plan_drops(timestamptz) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    execute 'grant execute on function public.shopify_plan_drops(timestamptz) to cvl_cron';
  end if;
end $$;
