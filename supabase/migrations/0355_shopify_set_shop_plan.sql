create or replace function shopify_app.set_shop_plan(p_shop text, p_handle text, p_interval text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_plan text;
  v_visits integer;
  v_account uuid;
  v_before jsonb;
begin
  select case p_handle
           when 'free-5k'  then 'free'
           when 'pro-10k'  then 'pro' when 'pro-25k' then 'pro' when 'pro-50k' then 'pro'
           when 'pro-100k' then 'pro' when 'pro-250k' then 'pro' when 'pro-500k' then 'pro'
         end,
         case p_handle
           when 'pro-10k' then 10000 when 'pro-25k' then 25000 when 'pro-50k' then 50000
           when 'pro-100k' then 100000 when 'pro-250k' then 250000 when 'pro-500k' then 500000
         end
    into v_plan, v_visits;
  if v_plan is null then
    raise exception 'set_shop_plan: unknown plan handle %', p_handle using errcode = '22023';
  end if;
  if p_interval is null or p_interval not in ('month', 'year') then
    raise exception 'set_shop_plan: interval must be month or year' using errcode = '22023';
  end if;

  select a.id, jsonb_build_object('plan', a.plan, 'plan_visits', a.plan_visits, 'plan_interval', a.plan_interval)
    into v_account, v_before
    from public.shopify_shops s
    join public.workspaces w on w.id = s.workspace_id and w.origin = 'shopify'
    join public.billing_accounts a on a.id = w.billing_account_id and a.billing_source = 'shopify'
   where s.shop_domain = lower(p_shop) and s.uninstalled_at is null and s.redacted_at is null;
  if v_account is null then
    raise exception 'set_shop_plan: shop % is not installed', p_shop using errcode = '22023';
  end if;

  update public.billing_accounts
     set plan = v_plan, plan_visits = v_visits, plan_interval = p_interval
   where id = v_account;

  insert into public.admin_audit (actor_id, actor_email, action, target_type, target_id, before, after, reason)
  select u.user_id, u.email, 'shopify.plan_set',
          'billing_account', v_account::text, v_before,
          jsonb_build_object('plan', v_plan, 'plan_visits', v_visits, 'plan_interval', p_interval,
                             'handle', p_handle, 'shop', lower(p_shop)),
          'Shopify App Pricing subscription, re-read from Shopify'
    from public.admin_users u where u.user_id = '50bddba6-e05f-4d83-8982-c52f6e20d1bf' and u.is_system;
  if not found then
    raise exception 'set_shop_plan: the system actor (0307) is missing' using errcode = '55000';
  end if;
end;
$$;

revoke all on function shopify_app.set_shop_plan(text, text, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function shopify_app.set_shop_plan(text, text, text) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function shopify_app.set_shop_plan(text, text, text) from service_role';
  end if;
end $$;
grant execute on function shopify_app.set_shop_plan(text, text, text) to cvl_shopify;
