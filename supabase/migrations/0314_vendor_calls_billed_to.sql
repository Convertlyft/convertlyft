alter table vendor_calls add column if not exists billed_to text not null default 'account';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'vendor_calls_billed_to_chk') then
    alter table vendor_calls add constraint vendor_calls_billed_to_chk check (billed_to in ('account', 'convertlyft'));
  end if;
end $$;

comment on column vendor_calls.billed_to is
  'Who pays (0314): account = the site''s credits (the trigger charges it); convertlyft = absorbed by us, never charged, not in the site''s daily valve.';

create or replace function vendor_calls_meter_credits() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.account_id is null and new.workspace_id is not null then
    select w.billing_account_id into new.account_id from public.workspaces w where w.id = new.workspace_id;
  end if;
  if new.workspace_id is not null and new.cost_usd is not null and new.cost_usd > 0
     and new.billed_to = 'account' then
    perform public.cvl_post_metered_spend(new.workspace_id, public.cvl_credits_for_usd(new.cost_usd, new.account_id), new.feature);
  end if;
  return new;
end $$;

create or replace function cvl_site_day_spend(ws uuid, day date default null) returns numeric
language sql stable security definer set search_path = '' as $$
  with site as (
    select coalesce(nullif(trim(w.timezone), ''), 'UTC') as tz from public.workspaces w where w.id = ws
  ), d as (
    select coalesce(day, (now() at time zone s.tz)::date) as day, s.tz from site s
  )
  select coalesce((
    select greatest(
      coalesce((select sum(r.cost_usd) from public.operator_runs r where r.workspace_id = ws and r.run_date = d.day), 0),
      coalesce((select sum(v.cost_usd) from public.vendor_calls v
                 where v.workspace_id = ws
                   and v.billed_to = 'account'
                   and v.created_at >= (d.day::timestamp at time zone d.tz)
                   and v.created_at <  ((d.day + 1)::timestamp at time zone d.tz)), 0)
    ) from d
  ), 0)
$$;
