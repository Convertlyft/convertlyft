create table if not exists seo_competitors (
  workspace_id      uuid not null references workspaces (id) on delete cascade,
  domain            text not null,
  tier              text not null default 'suggested',
  labs_intersections   integer,
  labs_avg_position    numeric,
  labs_etv             numeric,
  labs_updated_at      date,
  labs_read_at         timestamptz,
  suggested_at      timestamptz not null default now(),
  promoted_at       timestamptz,
  primary key (workspace_id, domain)
);

create table if not exists seo_competitor_sightings (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  tag           text not null,
  domain        text not null,
  run_date      date not null,
  depth         integer not null,
  status        text not null,
  position      integer,
  url           text,
  observed_at   timestamptz not null default now(),
  primary key (workspace_id, tag, domain)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_competitors_tier_check') then
    alter table seo_competitors add constraint seo_competitors_tier_check
      check (tier in ('suggested', 'primary', 'secondary'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'seo_competitor_sightings_status_check'
  ) then
    alter table seo_competitor_sightings add constraint seo_competitor_sightings_status_check
      check (status in ('ranked', 'not_seen'));
  end if;
end $$;

create index if not exists idx_seo_competitor_sightings_ws_date
  on seo_competitor_sightings (workspace_id, run_date);

alter table seo_competitors enable row level security;
alter table seo_competitor_sightings enable row level security;
