create table if not exists spider.run_summaries (
  run_id      text collate "C" primary key,
  tenant      text collate "C" not null,
  site_host   text collate "C" not null,
  origin      text collate "C",
  population  text collate "C" not null check (population in ('customer', 'research-sample')),
  status      text collate "C" not null,
  started_at  text collate "C",
  finished_at text collate "C",
  build_sha   text collate "C",
  rows_stored bigint,
  documents   bigint,
  ttfb_p50 bigint, ttfb_p90 bigint,
  lcp_p50 bigint, lcp_p90 bigint,
  cls_p50 double precision, cls_p90 double precision,
  written_at  text collate "C" not null
);
create index if not exists idx_run_summaries_site on spider.run_summaries (tenant, site_host, finished_at);

create table if not exists spider.run_issue_summaries (
  run_id         text collate "C" not null,
  issue_id       text collate "C" not null,
  severity       text collate "C",
  pages_affected bigint not null,
  pages_checked  bigint,
  primary key (run_id, issue_id)
);

revoke all on table spider.run_summaries, spider.run_issue_summaries from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table spider.run_summaries, spider.run_issue_summaries from anon, authenticated';
  end if;
end $$;
grant select, insert, update, delete on table spider.run_summaries, spider.run_issue_summaries to spider_hot;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (tenant) on table spider.run_summaries to cvl_eraser;
  end if;
end $$;
alter table spider.run_summaries enable row level security;
alter table spider.run_issue_summaries enable row level security;
drop policy if exists spider_hot_rows on spider.run_summaries;
create policy spider_hot_rows on spider.run_summaries for all to spider_hot using (true) with check (true);
drop policy if exists spider_hot_rows on spider.run_issue_summaries;
create policy spider_hot_rows on spider.run_issue_summaries for all to spider_hot using (true) with check (true);

insert into spider.schema_version (version, name) values
  (37, 'run-summaries')
on conflict (version) do nothing;
