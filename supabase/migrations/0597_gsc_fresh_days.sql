create table if not exists gsc_page_day_fresh (
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  site_url       text not null,
  day            date not null,
  page           text not null,
  clicks         integer not null default 0,
  impressions    integer not null default 0,
  ctr            double precision not null default 0,
  position       double precision not null default 0,
  fetched_by_sha text not null,
  fetched_at     timestamptz not null default now(),
  primary key (workspace_id, site_url, day, page)
);
alter table gsc_page_day_fresh enable row level security;

create table if not exists seo_gsc_query_day_fresh (
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  site_url       text not null,
  day            date not null,
  query          text not null,
  page           text not null,
  clicks         integer not null default 0,
  impressions    integer not null default 0,
  position       double precision not null default 0,
  fetched_by_sha text not null,
  fetched_at     timestamptz not null default now(),
  primary key (workspace_id, site_url, day, query, page)
);
alter table seo_gsc_query_day_fresh enable row level security;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.gsc_page_day_fresh, public.seo_gsc_query_day_fresh from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, delete on table public.gsc_page_day_fresh, public.seo_gsc_query_day_fresh to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.gsc_page_day_fresh, public.seo_gsc_query_day_fresh to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.gsc_page_day_fresh, public.seo_gsc_query_day_fresh to cvl_eraser;
  end if;
end $$;
