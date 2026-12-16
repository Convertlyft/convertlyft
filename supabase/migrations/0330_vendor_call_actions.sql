alter table vendor_calls add column if not exists action_id uuid;
alter table vendor_calls add column if not exists action_kind text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'vendor_calls_action_kind_chk') then
    alter table vendor_calls add constraint vendor_calls_action_kind_chk
      check (action_kind is null or action_kind in ('plan', 'crawl', 'rank-check', 'research', 'ai-visibility', 'background'));
  end if;
end $$;

create index if not exists vendor_calls_action_idx on vendor_calls (action_id) where action_id is not null;

comment on column vendor_calls.action_id is
  'The action this call was for (0330): a brief build, a crawl … Credits round once per action: each call is charged its action''s rounded total with it minus without it.';
comment on column vendor_calls.action_kind is
  'plan · crawl · rank-check · research · ai-visibility · background (0330). Cost of actions groups by it.';

alter table seo_briefs add column if not exists build_id uuid;
comment on column seo_briefs.build_id is
  'The action id (vendor_calls.action_id) of this brief''s current build (0330); a rebuild gets a new one.';

create or replace function vendor_calls_meter_credits() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  before_usd numeric;
  credits bigint;
begin
  if new.account_id is null and new.workspace_id is not null then
    select w.billing_account_id into new.account_id from public.workspaces w where w.id = new.workspace_id;
  end if;
  if new.workspace_id is not null and new.cost_usd is not null and new.cost_usd > 0
     and new.billed_to = 'account' then
    if new.action_id is null then
      credits := public.cvl_credits_for_usd(new.cost_usd, new.account_id);
    else
      select coalesce(sum(v.cost_usd), 0) into before_usd from public.vendor_calls v
       where v.action_id = new.action_id and v.billed_to = 'account' and v.cost_usd > 0;
      credits := public.cvl_credits_for_usd(before_usd + new.cost_usd, new.account_id)
               - public.cvl_credits_for_usd(before_usd, new.account_id);
    end if;
    perform public.cvl_post_metered_spend(new.workspace_id, credits, new.feature);
  end if;
  return new;
end $$;
