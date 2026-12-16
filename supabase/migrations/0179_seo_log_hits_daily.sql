create table if not exists seo_log_coverage (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  site          text not null,
  day           date not null,
  first_at      timestamptz not null,
  last_at       timestamptz not null,
  uploaded_at   timestamptz not null default now(),
  primary key (workspace_id, site, day, first_at)
);

create table if not exists seo_log_hits_daily (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  site          text not null,
  day           date not null,
  stretch_from  timestamptz not null,
  agent_family  text not null,
  verification  text not null,
  status        integer not null,
  url           text not null,
  hits          integer not null,
  primary key (workspace_id, site, day, stretch_from, agent_family, verification, status, url),
  foreign key (workspace_id, site, day, stretch_from)
    references seo_log_coverage (workspace_id, site, day, first_at) on delete cascade
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_log_hits_daily_family_check') then
    alter table seo_log_hits_daily add constraint seo_log_hits_daily_family_check
      check (agent_family in ('googlebot', 'google-other'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_log_hits_daily_verification_check') then
    alter table seo_log_hits_daily add constraint seo_log_hits_daily_verification_check
      check (verification in ('verified', 'unverified', 'fake'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_log_hits_daily_status_check') then
    alter table seo_log_hits_daily add constraint seo_log_hits_daily_status_check
      check (status between 100 and 599);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_log_hits_daily_hits_check') then
    alter table seo_log_hits_daily add constraint seo_log_hits_daily_hits_check
      check (hits > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_log_hits_daily_url_check') then
    alter table seo_log_hits_daily add constraint seo_log_hits_daily_url_check
      check (
        (verification = 'verified' and url like '/%' and char_length(url) <= 2048)
        or (verification <> 'verified' and url = '*')
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_log_coverage_span_check') then
    alter table seo_log_coverage add constraint seo_log_coverage_span_check
      check (last_at >= first_at);
  end if;
end $$;

alter table seo_log_hits_daily enable row level security;
alter table seo_log_coverage enable row level security;
do $$
begin
  revoke all on seo_log_hits_daily from anon, authenticated;
  revoke all on seo_log_coverage from anon, authenticated;
exception when undefined_object then
  null;
end $$;

comment on table seo_log_hits_daily is
  'Requests claiming to be a Google crawler, counted per UTC day, upload stretch, family, verification (verified/unverified/fake), status and URL. URL is kept only for verified rows. No client address and no raw log line is ever stored.';
comment on table seo_log_coverage is
  'Which stretch of which UTC day each uploaded server log covered (first and last request that day). A missing seo_log_hits_daily row is zero inside these days and unknown outside them.';
