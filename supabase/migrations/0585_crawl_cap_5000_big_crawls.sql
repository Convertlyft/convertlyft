set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table crawl_jobs drop constraint if exists crawl_jobs_max_pages_check;
alter table crawl_jobs add constraint crawl_jobs_max_pages_check check (max_pages between 1 and 5000);

create or replace function public.cvl_big_crawls_running() returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::int from spider.runs r
   where r.status = 'running' and r.max_pages > 500
     and r.started_at > to_char(timezone('utc', now()) - interval '24 hours', 'YYYY-MM-DD HH24:MI:SS')
     and (r.heartbeat_at >= extract(epoch from now())::bigint - 300
          or exists (select 1 from spider.crawl_jobs j where j.run_id = r.id and j.claimed_by is null))
$$;

revoke execute on function public.cvl_big_crawls_running() from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.cvl_big_crawls_running() from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke execute on function public.cvl_big_crawls_running() from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function public.cvl_big_crawls_running() to cvl_dashboard;
  end if;
end $$;
