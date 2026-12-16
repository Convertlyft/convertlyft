alter table crawl_jobs add column if not exists bytes_fetched bigint check (bytes_fetched >= 0);
alter table crawl_jobs add column if not exists cpu_seconds numeric(12, 3) check (cpu_seconds >= 0);

alter table seo_audit_runs add column if not exists bytes_fetched bigint check (bytes_fetched >= 0);
alter table seo_audit_runs add column if not exists cpu_seconds numeric(12, 3) check (cpu_seconds >= 0);
