alter table public.plan_overrides add column if not exists plan_visits integer
  check (plan_visits is null or plan_visits > 0);
comment on column public.plan_overrides.plan_visits is
  'The Pro step (visits a month) a comp is at (0358); null for a comp with no step. Read when the override is the effective plan.';

drop function if exists public.cvl_plan_override(uuid);
create function public.cvl_plan_override(acct uuid)
returns table (id uuid, plan text, source text, label text, ends_at timestamptz, plan_visits integer)
language sql stable security definer set search_path = '' as $$
  select p.id, p.plan, p.source, p.label, p.ends_at, p.plan_visits from public.plan_overrides p
   where p.billing_account_id = acct and p.closed_at is null
     and p.starts_at <= now() and (p.ends_at is null or p.ends_at > now())
   order by public.cvl_plan_rank(p.plan) desc
   limit 1
$$;
revoke all on function public.cvl_plan_override(uuid) from public;
do $m$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.cvl_plan_override(uuid) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.cvl_plan_override(uuid) from authenticated;
  end if;
end $m$;

create or replace function public.cvl_account_allowances(acct uuid)
returns table (kind text, lim integer, used bigint, cadence text)
language plpgsql stable security definer set search_path = '' as $$
declare
  month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
  row_ public.pricing_v2_allowances%rowtype;
begin
  select s.* into row_
    from public.billing_accounts a
    left join lateral public.cvl_plan_override(a.id) o on true
    join public.pricing_v2_allowances s on s.plan = public.cvl_effective_plan(a.id)
   where a.id = acct
   order by (s.step_visits = coalesce(
              case when o.plan = public.cvl_effective_plan(a.id) and o.plan_visits is not null
                   then greatest(o.plan_visits, coalesce(a.plan_visits, 0)) end,
              a.plan_visits, 0)) desc, s.step_visits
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
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.cvl_plan_override(uuid) to service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function public.cvl_plan_override(uuid) to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant execute on function public.cvl_plan_override(uuid) to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant execute on function public.cvl_plan_override(uuid) to cvl_admin;
  end if;
end $m$;
