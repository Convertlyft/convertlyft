create table if not exists public.pricing_v2_allowances (
  plan             text not null check (plan in ('free', 'pro')),
  step_visits      integer not null check (step_visits > 0),
  page_plans       integer not null check (page_plans >= 0),
  fix_drafts       integer not null check (fix_drafts >= 0),
  keywords         integer not null check (keywords >= 0),
  keywords_cadence text not null check (keywords_cadence in ('daily', 'weekly')),
  competitors      integer not null check (competitors >= 0),
  primary key (plan, step_visits)
);
alter table public.pricing_v2_allowances enable row level security;

insert into public.pricing_v2_allowances (plan, step_visits, page_plans, fix_drafts, keywords, keywords_cadence, competitors) values
  ('free', 5000, 2, 10, 50, 'weekly', 2),
  ('pro', 10000, 5, 25, 100, 'daily', 4),
  ('pro', 25000, 10, 50, 200, 'daily', 6),
  ('pro', 50000, 20, 100, 400, 'daily', 10),
  ('pro', 100000, 40, 150, 800, 'daily', 15),
  ('pro', 250000, 80, 250, 1500, 'daily', 20),
  ('pro', 500000, 150, 400, 2000, 'daily', 30)
on conflict (plan, step_visits) do update set
  page_plans = excluded.page_plans, fix_drafts = excluded.fix_drafts, keywords = excluded.keywords,
  keywords_cadence = excluded.keywords_cadence, competitors = excluded.competitors;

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
           where w.billing_account_id = acct and f.source_kind = 'fix' and f.updated_at >= month_start)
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

revoke execute on function public.cvl_account_allowances(uuid) from public;
do $m$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.cvl_account_allowances(uuid) from anon, authenticated;
  end if;
end $m$;
