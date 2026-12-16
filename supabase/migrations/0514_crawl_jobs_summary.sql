alter table public.crawl_jobs add column if not exists summary jsonb;
alter table public.crawl_jobs add column if not exists summary_at timestamptz;
