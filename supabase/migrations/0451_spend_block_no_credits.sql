set lock_timeout = '3s';

create or replace function public.cvl_spend_block(ws uuid, platform_cap_usd numeric default null) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when public.cvl_account_suspension(ws) is not null then 'suspended'
    when public.cvl_platform_day_spend() >= coalesce(platform_cap_usd, 20) then 'platform'
  end
$$;

comment on function public.cvl_spend_block(uuid, numeric) is
  'NULL = go. ''suspended'' (0259) before ''platform'' (0245). Credits never block (0451, CVL-448). Asked before paid work starts.';
