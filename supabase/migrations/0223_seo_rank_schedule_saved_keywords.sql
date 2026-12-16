alter table seo_rank_targets add column if not exists schedule text not null default 'weekly';
alter table seo_rank_targets add column if not exists location_name text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_rank_targets_schedule_check') then
    alter table seo_rank_targets add constraint seo_rank_targets_schedule_check
      check (schedule in ('daily', 'weekly', 'monthly', 'manual'));
  end if;
end $$;

comment on column seo_rank_targets.schedule is
  'Which batch days buy this market: daily (every day), weekly (Mondays), monthly (the first Monday of the month) or manual (only Check now). The batch fires daily at 02:00 UTC; the first rank run of a site buys every market it has, whatever this says.';
comment on column seo_rank_targets.location_name is
  'The provider''s name for a sub-country location (a city) when location_code is one; NULL = a whole country. A label: location_code is what is bought.';

alter table seo_keyword_research add column if not exists mode text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_keyword_research_mode_check') then
    alter table seo_keyword_research add constraint seo_keyword_research_mode_check
      check (mode is null or mode in ('ideas', 'suggestions', 'related'));
  end if;
end $$;

comment on column seo_keyword_research.mode is
  'Which question the pull asked: ideas (category ideas), suggestions (phrase match) or related (people also search for). NULL = stored before modes existed, all of which asked for ideas.';

create table if not exists seo_saved_keywords (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  location_code integer not null,
  language_code text not null,
  keyword       text not null,
  tags          text[] not null default '{}',
  saved_at      timestamptz not null default now(),
  primary key (workspace_id, location_code, language_code, keyword)
);

alter table seo_saved_keywords enable row level security;
do $$
begin
  revoke all on seo_saved_keywords from anon, authenticated;
exception when undefined_object then
  null;
end $$;

comment on table seo_saved_keywords is
  'Keywords an owner kept from research (SEO room wave 2, P2), with tags. Free: saving buys nothing and schedules nothing. Tracking one is a separate step that writes seo_rank_targets.';
