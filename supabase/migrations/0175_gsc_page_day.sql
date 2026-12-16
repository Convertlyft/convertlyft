create table if not exists gsc_page_day (
  workspace_id    uuid not null references workspaces (id) on delete cascade,
  site_url        text not null,
  search_type     text not null,
  day             date not null,
  page            text not null,
  clicks          integer not null,
  impressions     integer not null,
  ctr             double precision not null,
  position        double precision not null,
  tz_basis        text not null default 'America/Los_Angeles',
  fetched_by_sha  text not null,
  fetched_at      timestamptz not null default now(),
  primary key (workspace_id, site_url, search_type, day, page)
);

create table if not exists gsc_capture_coverage (
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  site_url         text not null,
  search_type      text not null,
  covered_from     date,
  covered_through  date,
  last_attempt_at  timestamptz not null default now(),
  last_error       text,
  primary key (workspace_id, site_url, search_type)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'gsc_page_day_search_type_check') then
    alter table gsc_page_day add constraint gsc_page_day_search_type_check
      check (search_type in ('web', 'image', 'video', 'news', 'discover', 'googleNews'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'gsc_page_day_tz_basis_check') then
    alter table gsc_page_day add constraint gsc_page_day_tz_basis_check
      check (tz_basis = 'America/Los_Angeles');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'gsc_page_day_counts_check') then
    alter table gsc_page_day add constraint gsc_page_day_counts_check
      check (clicks >= 0 and impressions >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'gsc_capture_coverage_search_type_check') then
    alter table gsc_capture_coverage add constraint gsc_capture_coverage_search_type_check
      check (search_type in ('web', 'image', 'video', 'news', 'discover', 'googleNews'));
  end if;
end $$;

alter table gsc_page_day enable row level security;
alter table gsc_capture_coverage enable row level security;
do $$
begin
  revoke all on gsc_page_day from anon, authenticated;
  revoke all on gsc_capture_coverage from anon, authenticated;
exception when undefined_object then
  null;
end $$;

comment on table gsc_page_day is
  'Search Console searchAnalytics, page × day × search type, as Google returned it. day is a GSC (America/Los_Angeles) day. Absent rows mean zero only inside gsc_capture_coverage.';
comment on table gsc_capture_coverage is
  'Which GSC days were asked per property and search type. A missing gsc_page_day row is zero inside [covered_from, covered_through] and unknown outside it.';
