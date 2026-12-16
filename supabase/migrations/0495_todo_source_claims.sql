alter table todo_source_checks add column if not exists claimed_until timestamptz null;
alter table todo_source_checks add column if not exists claimed_by text null;
alter table todo_source_checks add column if not exists attempted_crawl text null;
