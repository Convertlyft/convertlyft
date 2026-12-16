alter table seo_rank_targets add column if not exists created_at timestamptz;
alter table seo_rank_targets alter column created_at set default now();

comment on column seo_rank_targets.created_at is
  'When this market was added (0274). NULL for markets added before 0274: that date was never stored.';

create table if not exists seo_rank_keyword_meta (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  location_code integer not null,
  language_code text not null,
  device        text not null,
  keyword       text not null,
  source        text not null check (source in ('you', 'suggested')),
  added_at      timestamptz not null default now(),
  primary key (workspace_id, location_code, language_code, device, keyword)
);

comment on table seo_rank_keyword_meta is
  'Where each tracked keyword came from (you / suggested) and when it was added, per market (0274). No backfill: older keywords have no row.';

alter table seo_rank_keyword_meta enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table seo_rank_keyword_meta from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on table seo_rank_keyword_meta from cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table seo_rank_keyword_meta to cvl_dashboard;
  end if;
end $$;
