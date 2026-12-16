alter table public.crawl_jobs add column if not exists free_scan boolean not null default false;
create index if not exists crawl_jobs_free_scan_recent on public.crawl_jobs (created_at) where free_scan;

create or replace function public.cvl_account_pages_used(acct uuid, except_run uuid default null, except_job uuid default null) returns bigint
language sql stable security definer set search_path = '' as $$
  select (
    coalesce((select sum(public.cvl_audit_pages(r.summary))
       from public.seo_audit_runs r join public.workspaces w on w.id = r.workspace_id
      where w.billing_account_id = acct
        and r.provider = 'spider' and r.source = 'app' and r.status = 'done'
        and coalesce(r.counts_against_quota, true)
        and r.finished_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
        and (except_run is null or r.id <> except_run)), 0)
    + coalesce((select sum(least(coalesce(j.pages_crawled, 0), j.max_pages))
       from public.crawl_jobs j join public.workspaces w on w.id = j.workspace_id
      where w.billing_account_id = acct
        and j.status in ('done', 'failed', 'cancelled')
        and not j.free_scan
        and j.finished_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
        and (except_job is null or j.id <> except_job)), 0)
  )::bigint
$$;

create or replace function cvl_meter_crawl_job_pages() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  pages bigint;
  acct uuid;
  allowance integer;
  free_left bigint := 0;
begin
  if new.status not in ('done', 'failed', 'cancelled') or old.status = new.status then
    return null;
  end if;
  if new.free_scan then
    return null;
  end if;
  pages := least(coalesce(new.pages_crawled, 0), new.max_pages)::bigint;
  select w.billing_account_id into acct from public.workspaces w where w.id = new.workspace_id;
  if acct is not null then
    allowance := public.cvl_account_pages_per_month(acct);
    if allowance is not null then
      free_left := greatest(0, allowance - public.cvl_account_pages_used(acct, null, new.id));
    end if;
  end if;
  perform public.cvl_post_metered_spend(new.workspace_id, greatest(0, pages - free_left), 'crawl-pages');
  return null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (free_scan) on table public.crawl_jobs to cvl_cron;
  end if;
end $$;
