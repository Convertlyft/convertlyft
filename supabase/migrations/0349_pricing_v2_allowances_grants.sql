create or replace function public.cvl_account_allowances(acct uuid)
returns table (kind text, lim integer, used bigint, cadence text)
language plpgsql stable security definer set search_path = '' as $$
declare
  month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
  row_ public.pricing_v2_allowances%rowtype;
begin
  select s.* into row_
    from public.billing_accounts a
    join public.pricing_v2_allowances s on s.plan = public.cvl_effective_plan(a.id)
   where a.id = acct
   order by (s.step_visits = coalesce(a.plan_visits, 0)) desc, s.step_visits
   limit 1;

  return query
  select 'page_plans', row_.page_plans,
         (select count(*) from public.seo_briefs b join public.workspaces w on w.id = b.workspace_id
           where w.billing_account_id = acct
             and (b.status in ('queued', 'crawling') or (b.status = 'ready' and b.generated_at >= month_start))),
         null::text
  union all
  select 'fix_drafts', row_.fix_drafts,
         (select count(*) from public.content_drafts d join public.workspaces w on w.id = d.workspace_id
           where w.billing_account_id = acct and d.created_at >= month_start)
       + (select count(*) from public.seo_drafts f join public.workspaces w on w.id = f.workspace_id
           where w.billing_account_id = acct and f.source_kind = 'fix' and f.created_at >= month_start)
       + (select count(distinct coalesce(v.action_id::text, v.id::text)) from public.vendor_calls v
           where v.account_id = acct and v.feature = 'error-fix-draft' and v.created_at >= month_start),
         null::text
  union all
  select 'keywords', row_.keywords,
         (select coalesce(sum(cardinality(t.keywords)), 0) from public.seo_rank_targets t
            join public.workspaces w on w.id = t.workspace_id where w.billing_account_id = acct),
         row_.keywords_cadence
  union all
  select 'competitors', row_.competitors,
         (select count(distinct (c.workspace_id, c.domain)) from public.seo_competitor_scores c
            join public.workspaces w on w.id = c.workspace_id
           where w.billing_account_id = acct and c.used),
         null::text;
end $$;

do $m$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function public.cvl_account_allowances(uuid) to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant execute on function public.cvl_account_allowances(uuid) to cvl_cron;
  end if;
end $m$;
