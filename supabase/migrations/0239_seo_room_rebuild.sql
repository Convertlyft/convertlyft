alter table seo_competitor_sightings add column if not exists local_position integer;
alter table seo_competitor_sightings drop constraint if exists seo_competitor_sightings_status_check;
alter table seo_competitor_sightings add constraint seo_competitor_sightings_status_check
  check (status in ('ranked', 'not_seen', 'untracked'));

alter table seo_competitors add column if not exists label text;
alter table seo_competitors add column if not exists state text;
alter table seo_competitors add column if not exists dismiss_until timestamptz;
alter table seo_competitors add column if not exists dismiss_baseline_shared_count integer;
alter table seo_competitors add column if not exists state_at timestamptz;
alter table seo_competitors drop constraint if exists seo_competitors_state_check;
alter table seo_competitors add constraint seo_competitors_state_check
  check (state is null or state in ('pinned', 'dismissed'));

alter table seo_site_context add column if not exists brand_terms text[] not null default '{}';
alter table seo_site_context add column if not exists city text;
alter table seo_site_context add column if not exists device text;
alter table seo_site_context add column if not exists wizard_step integer not null default 0;
alter table seo_site_context add column if not exists wizard_done_at timestamptz;
alter table seo_site_context add column if not exists crawl_schedule text;
alter table seo_site_context add column if not exists crawl_max_pages integer;
alter table seo_site_context add column if not exists crawl_sources text[];

create table if not exists seo_gsc_queries (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  site_url     text not null,
  query        text not null,
  page         text not null,
  clicks       integer not null default 0,
  impressions  integer not null default 0,
  position     double precision not null default 0,
  window_from  date not null,
  window_to    date not null,
  captured_at  timestamptz not null default now(),
  primary key (workspace_id, site_url, query, page)
);

create table if not exists seo_keyword_enrichment (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  location_code integer not null,
  keyword       text not null,
  volume        integer,
  difficulty    integer,
  intent        text,
  monthly       jsonb,
  fetched_at    timestamptz not null default now(),
  primary key (workspace_id, location_code, keyword)
);

create table if not exists seo_keyword_page_map (
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  location_code    integer not null,
  keyword          text not null,
  page_url         text,
  sources          text[] not null default '{}',
  money            boolean not null default false,
  money_override   boolean,
  page_override    text,
  brand            boolean not null default false,
  tracked          boolean not null default false,
  volume           integer,
  difficulty       integer,
  intent           text,
  position         integer,
  gsc_avg_position numeric(6, 1),
  gsc_impressions  integer not null default 0,
  gsc_clicks       integer not null default 0,
  gsc_date         date,
  gap_query        text,
  refreshed_at     timestamptz,
  updated_at       timestamptz not null default now(),
  primary key (workspace_id, location_code, keyword)
);
create index if not exists seo_keyword_page_map_ws_volume
  on seo_keyword_page_map (workspace_id, location_code, volume desc nulls last, keyword);

insert into seo_keyword_page_map (workspace_id, location_code, keyword, sources)
select workspace_id, location_code, lower(keyword), '{added}'
  from seo_saved_keywords
on conflict (workspace_id, location_code, keyword) do nothing;

create table if not exists seo_competitor_scores (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  location_code integer not null,
  domain        text not null,
  lane          text not null check (lane in ('business', 'local', 'authority', 'directory')),
  score         numeric(14, 1),
  shared_money  integer not null default 0,
  of_money      integer not null default 0,
  top3          integer not null default 0,
  avg_position  numeric(6, 1),
  qualifies     boolean not null default false,
  used          boolean not null default false,
  state         text not null default 'none',
  reason        text not null default '',
  last_seen     date,
  scored_at     timestamptz not null default now(),
  primary key (workspace_id, location_code, domain, lane)
);

create table if not exists seo_flow_keyword_pool (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  location_code integer not null,
  source        text not null check (source in ('competitor', 'related', 'question')),
  keyword       text not null,
  domain        text not null default '',
  seed          text,
  position      integer,
  url           text,
  volume        integer,
  difficulty    integer,
  intent        text,
  fetched_at    timestamptz not null default now(),
  primary key (workspace_id, location_code, source, keyword, domain)
);

create table if not exists seo_opportunities (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  location_code integer not null,
  keyword       text not null,
  page_url      text,
  action        text not null check (action in ('improve', 'create', 'track')),
  kind          text not null,
  priority      numeric(14, 4),
  volume        integer,
  difficulty    integer,
  intent        text,
  position      numeric(6, 1),
  impressions   integer not null default 0,
  reason        text not null default '',
  evidence_date date not null default current_date,
  added_by_user boolean not null default false,
  acted         text,
  acted_at      timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (workspace_id, location_code, keyword)
);
create index if not exists seo_opportunities_ws_priority
  on seo_opportunities (workspace_id, location_code, priority desc nulls last, keyword);

create table if not exists seo_briefs (
  id            uuid not null default gen_random_uuid() unique,
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  location_code integer not null,
  keyword       text not null,
  page_url      text,
  top_urls      jsonb not null default '[]',
  facts         jsonb not null default '[]',
  own_facts     jsonb,
  checklist     jsonb not null default '[]',
  groups        jsonb not null default '{}',
  suggestions   jsonb,
  decisions     jsonb not null default '{}',
  status        text not null default 'queued'
                check (status in ('queued', 'crawling', 'ready', 'not-enough-evidence', 'failed')),
  suggestions_status text not null default 'pending'
                check (suggestions_status in ('pending', 'ready', 'credits-out', 'failed')),
  crawl_job_id  text,
  reason        text,
  generated_at  timestamptz,
  opened_at     timestamptz,
  updated_at    timestamptz not null default now(),
  primary key (workspace_id, location_code, keyword)
);

create table if not exists seo_drafts (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  page_url     text,
  title        text not null default '',
  meta         text not null default '',
  h1           text not null default '',
  outline      jsonb not null default '[]',
  source_kind  text not null check (source_kind in ('brief', 'fix')),
  source_ref   text not null,
  why          jsonb not null default '[]',
  status       text not null default 'draft' check (status in ('draft', 'ready', 'published')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (workspace_id, source_kind, source_ref)
);
create index if not exists seo_drafts_ws_updated on seo_drafts (workspace_id, updated_at desc);

create table if not exists seo_directory_domains (
  domain          text primary key,
  workspace_count integer not null,
  computed_at     timestamptz not null default now()
);

create table if not exists seo_flow_runs (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  crawl_id     text not null,
  status       text not null default 'queued'
               check (status in ('queued', 'running', 'done', 'waiting-for-cap', 'failed', 'superseded')),
  steps        jsonb not null default '{}',
  from_step    text,
  requested_by text not null default 'auto',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (workspace_id, crawl_id)
);
create unique index if not exists seo_flow_runs_one_active
  on seo_flow_runs (workspace_id) where status in ('queued', 'running');

alter table seo_gsc_queries enable row level security;
alter table seo_keyword_enrichment enable row level security;
alter table seo_keyword_page_map enable row level security;
alter table seo_competitor_scores enable row level security;
alter table seo_flow_keyword_pool enable row level security;
alter table seo_opportunities enable row level security;
alter table seo_briefs enable row level security;
alter table seo_drafts enable row level security;
alter table seo_directory_domains enable row level security;
alter table seo_flow_runs enable row level security;
do $$
begin
  revoke all on seo_gsc_queries, seo_keyword_enrichment, seo_keyword_page_map, seo_competitor_scores, seo_flow_keyword_pool,
    seo_opportunities, seo_briefs, seo_drafts, seo_directory_domains, seo_flow_runs from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    return;
  end if;
  revoke all on table public.seo_gsc_queries, public.seo_keyword_enrichment, public.seo_keyword_page_map, public.seo_competitor_scores,
    public.seo_flow_keyword_pool, public.seo_opportunities, public.seo_briefs, public.seo_drafts,
    public.seo_directory_domains, public.seo_flow_runs from cvl_local_ro;
  grant select on table public.seo_gsc_queries, public.seo_keyword_enrichment, public.seo_keyword_page_map, public.seo_competitor_scores,
    public.seo_flow_keyword_pool, public.seo_opportunities, public.seo_briefs, public.seo_drafts,
    public.seo_directory_domains, public.seo_flow_runs to cvl_local_ro;
end $$;

comment on table seo_flow_runs is
  'SEO room rebuild: one automatic chain run per (site, crawl) — crawl, enrich, competitors, opportunities, briefs — with per-step status. The Dashboard progress strip reads it.';
comment on table seo_directory_domains is
  'SEO room rebuild: how many workspaces saw a domain in their SERPs (aggregate only, no tenant data). Feeds the "directory" label.';
