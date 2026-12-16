set lock_timeout = '3s';
set statement_timeout = '60s';

create table if not exists seo_keyword_month_adds (
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  month          date not null,
  location_code  integer not null,
  language_code  text not null,
  device         text not null,
  keyword        text not null,
  first_added_at timestamptz not null default now(),
  primary key (workspace_id, month, location_code, language_code, device, keyword)
);
comment on table seo_keyword_month_adds is
  'Searches started in rank tracking per market per UTC month (0452): the swap cap counts these; untracking never deletes them.';
alter table seo_keyword_month_adds enable row level security;

insert into seo_keyword_month_adds (workspace_id, month, location_code, language_code, device, keyword, first_added_at)
select m.workspace_id, date_trunc('month', m.added_at at time zone 'UTC')::date, m.location_code, m.language_code, m.device, m.keyword, m.added_at
  from seo_rank_keyword_meta m
 where m.added_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
on conflict do nothing;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table seo_keyword_month_adds from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table seo_keyword_month_adds to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table seo_keyword_month_adds to cvl_eraser;
  end if;
end $$;
