create table if not exists seo_gsc_query_day (
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  site_url       text not null,
  day            date not null,
  query          text not null,
  page           text not null,
  clicks         integer not null default 0,
  impressions    integer not null default 0,
  position       double precision not null default 0,
  fetched_by_sha text,
  fetched_at     timestamptz not null default now(),
  primary key (workspace_id, site_url, day, query, page)
);
alter table seo_gsc_query_day enable row level security;

alter table gsc_capture_coverage drop constraint if exists gsc_capture_coverage_search_type_check;
alter table gsc_capture_coverage add constraint gsc_capture_coverage_search_type_check
  check (search_type in ('web', 'image', 'video', 'news', 'discover', 'googleNews', 'query'));

alter table if exists seo_gsc_queries rename to seo_gsc_queries_snapshot;

create or replace view seo_gsc_queries with (security_invoker = true) as
with held as (
  select workspace_id, site_url, max(day) window_to from seo_gsc_query_day group by workspace_id, site_url
)
select d.workspace_id, d.site_url, d.query, d.page,
       sum(d.clicks)::int clicks, sum(d.impressions)::int impressions,
       case when sum(d.impressions) > 0 then sum(d.position * d.impressions) / sum(d.impressions) else avg(d.position) end position,
       h.window_to - 27 window_from, h.window_to, max(d.fetched_at) captured_at
  from seo_gsc_query_day d
  join held h on h.workspace_id = d.workspace_id and h.site_url = d.site_url
 where d.day > h.window_to - 28
 group by d.workspace_id, d.site_url, d.query, d.page, h.window_to
union all
select s.workspace_id, s.site_url, s.query, s.page, s.clicks, s.impressions, s.position, s.window_from, s.window_to, s.captured_at
  from seo_gsc_queries_snapshot s
 where not exists (select 1 from seo_gsc_query_day d where d.workspace_id = s.workspace_id and d.site_url = s.site_url);

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.seo_gsc_query_day, public.seo_gsc_queries from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update on table public.seo_gsc_query_day to cvl_cron;
    grant select on table public.seo_gsc_queries to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.seo_gsc_query_day to cvl_eraser;
    grant select (workspace_id), delete on table public.seo_gsc_queries_snapshot to cvl_eraser;
  end if;
end $$;
