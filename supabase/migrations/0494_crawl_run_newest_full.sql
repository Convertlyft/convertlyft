create or replace function public.cvl_try_jsonb(t text) returns jsonb
language plpgsql immutable set search_path = '' as $$
begin
  return t::jsonb;
exception when others then
  return null;
end $$;

create or replace function public.cvl_crawl_run_newest_full(per_site integer default 2)
returns table (workspace_id uuid, run_id text)
language sql stable security definer set search_path = '' as $$
  with full_runs as (
    select w.id as ws, r.id as rid, coalesce(r.finished_at, r.started_at) as at,
           regexp_replace(lower(split_part(split_part(r.start_url, '://', 2), '/', 1)), '^www\.|:[0-9]+$', '', 'g') as host,
           public.cvl_try_jsonb(r.config) as cfg
      from spider.runs r
      join public.workspaces w on w.id::text = lower(r.tenant)
     where r.status = 'done'
  ), ranked as (
    select f.ws, f.rid, row_number() over (partition by f.ws, f.host order by f.at desc, f.rid desc) as rn
      from full_runs f
     where f.cfg is not null
       and case when jsonb_typeof(f.cfg -> 'listUrls') = 'array' then jsonb_array_length(f.cfg -> 'listUrls') = 0 else true end
  )
  select x.ws, x.rid from ranked x where x.rn <= greatest(coalesce(per_site, 2), 1)
$$;

revoke all on function public.cvl_try_jsonb(text) from public;
revoke all on function public.cvl_crawl_run_newest_full(integer) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.cvl_try_jsonb(text) from anon, authenticated;
    revoke all on function public.cvl_crawl_run_newest_full(integer) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant execute on function public.cvl_crawl_run_newest_full(integer) to cvl_cron;
  end if;
end $$;
