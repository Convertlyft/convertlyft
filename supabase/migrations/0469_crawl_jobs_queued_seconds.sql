alter table public.crawl_jobs add column if not exists queued_seconds numeric;
alter table public.crawl_jobs drop constraint if exists crawl_jobs_queued_seconds_check;
alter table public.crawl_jobs add constraint crawl_jobs_queued_seconds_check check (queued_seconds >= 0) not valid;
alter table public.crawl_jobs validate constraint crawl_jobs_queued_seconds_check;
