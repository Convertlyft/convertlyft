create table if not exists public.allowance_grants (
  id                 uuid primary key default gen_random_uuid(),
  billing_account_id uuid not null references public.billing_accounts(id) on delete cascade,
  kind               text not null check (kind in ('page_plans', 'fix_drafts', 'keywords', 'competitors')),
  extra              integer not null check (extra between 1 and 100000),
  starts_at          timestamptz not null default now(),
  ends_at            timestamptz not null,
  reason             text not null check (length(reason) between 1 and 500),
  granted_by         uuid,
  created_at         timestamptz not null default now(),
  constraint allowance_grants_ends_after_start check (ends_at > starts_at)
);
create index if not exists allowance_grants_account_idx on public.allowance_grants (billing_account_id, ends_at);
alter table public.allowance_grants enable row level security;
revoke all on table public.allowance_grants from public;
do $r$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.allowance_grants from anon, authenticated;
  end if;
end $r$;

create or replace function public.cvl_account_allowances(acct uuid)
returns table (kind text, lim integer, used bigint, cadence text)
language plpgsql stable security definer set search_path = '' as $$
declare
  month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
  row_ public.pricing_v2_allowances%rowtype;
  g record;
begin
  select coalesce(sum(x.extra) filter (where x.kind = 'page_plans'), 0)::int as page_plans,
         coalesce(sum(x.extra) filter (where x.kind = 'fix_drafts'), 0)::int as fix_drafts,
         coalesce(sum(x.extra) filter (where x.kind = 'keywords'), 0)::int as keywords,
         coalesce(sum(x.extra) filter (where x.kind = 'competitors'), 0)::int as competitors
    into g
    from public.allowance_grants x
   where x.billing_account_id = acct and x.starts_at <= now() and x.ends_at > now();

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
  select 'page_plans', row_.page_plans + g.page_plans,
         (select count(*) from public.seo_briefs b join public.workspaces w on w.id = b.workspace_id
           where w.billing_account_id = acct
             and b.status = 'ready' and b.suggestions_status <> 'failed' and b.generated_at >= month_start),
         null::text
  union all
  select 'fix_drafts', row_.fix_drafts + g.fix_drafts,
         (select count(*) from public.content_drafts d join public.workspaces w on w.id = d.workspace_id
           where w.billing_account_id = acct and d.created_at >= month_start)
       + (select count(*) from public.seo_drafts f join public.workspaces w on w.id = f.workspace_id
           where w.billing_account_id = acct and f.source_kind = 'fix' and f.created_at >= month_start)
       + (select count(distinct coalesce(v.action_id::text, v.id::text)) from public.vendor_calls v
           where v.account_id = acct and v.feature = 'error-fix-draft' and v.created_at >= month_start),
         null::text
  union all
  select 'keywords', row_.keywords + g.keywords,
         (select coalesce(sum(cardinality(t.keywords)), 0) from public.seo_rank_targets t
            join public.workspaces w on w.id = t.workspace_id where w.billing_account_id = acct),
         row_.keywords_cadence
  union all
  select 'competitors', row_.competitors + g.competitors,
         (select count(distinct (c.workspace_id, c.domain)) from public.seo_competitor_scores c
            join public.workspaces w on w.id = c.workspace_id
           where w.billing_account_id = acct and c.used),
         null::text;
end $$;

create or replace function public.cvl_account_allowance_grants(acct uuid)
returns table (kind text, extra integer, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select x.kind, sum(x.extra)::int, max(x.ends_at)
    from public.allowance_grants x
   where x.billing_account_id = acct and x.starts_at <= now() and x.ends_at > now()
   group by x.kind
$$;
revoke all on function public.cvl_account_allowance_grants(uuid) from public;
do $g$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.cvl_account_allowance_grants(uuid) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function public.cvl_account_allowance_grants(uuid) to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant execute on function public.cvl_account_allowance_grants(uuid) to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select, insert on table public.allowance_grants to cvl_admin;
    grant execute on function public.cvl_account_allowances(uuid) to cvl_admin;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (billing_account_id, granted_by) on table public.allowance_grants to cvl_eraser;
  end if;
end $g$;
