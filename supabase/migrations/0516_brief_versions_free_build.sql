create table if not exists public.seo_brief_versions (
  id                uuid primary key default gen_random_uuid(),
  brief_id          uuid not null,
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  location_code     integer not null,
  keyword           text not null,
  page_url          text,
  source            text not null check (source in ('build', 'rebuild', 'pre-rebuild')),
  build_id          uuid,
  status            text,
  suggestions_status text,
  reason            text,
  fill_ins          integer,
  suggestions       jsonb,
  facts             jsonb,
  groups            jsonb,
  checklist         jsonb,
  top_urls          jsonb,
  own_facts         jsonb,
  relevance         jsonb,
  started_at        timestamptz,
  generated_at      timestamptz,
  ready_at          timestamptz,
  free_build        boolean,
  cost_usd          numeric,
  created_at        timestamptz not null default now()
);
create index if not exists seo_brief_versions_brief on public.seo_brief_versions (brief_id, created_at);
create index if not exists seo_brief_versions_ws on public.seo_brief_versions (workspace_id, created_at);
comment on table public.seo_brief_versions is
  'Every generation of an SEO content brief, append-only and private: the owner''s store (0516, CVL-626 B1).';
alter table public.seo_brief_versions enable row level security;

alter table public.seo_briefs add column if not exists free_build boolean not null default false;
comment on column public.seo_briefs.free_build is
  'The latest build was the free CVL-626 rebuild: not counted against the month''s SEO content briefs (0516).';

do $$
begin
  revoke all on table public.seo_brief_versions from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.seo_brief_versions from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant insert on table public.seo_brief_versions to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant insert on table public.seo_brief_versions to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.seo_brief_versions to cvl_eraser;
  end if;
end $$;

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
             and b.status = 'ready' and b.suggestions_status <> 'failed' and b.generated_at >= month_start
             and not b.free_build),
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
