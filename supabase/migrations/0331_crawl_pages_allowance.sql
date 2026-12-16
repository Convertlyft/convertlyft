create or replace function public.cvl_account_pages_per_month(acct uuid) returns integer
language plpgsql stable security definer set search_path = '' as $$
begin
  return (select p.pages_per_month
    from public.price_book_plans p
    join public.billing_accounts a on a.id = acct
   where p.version = public.cvl_account_price_version(acct)
     and p.plan = public.cvl_effective_plan(acct)
   order by (coalesce(p.step_visits, 0) = coalesce(a.plan_visits, 0)) desc, coalesce(p.step_visits, 0)
   limit 1);
end $$;

create or replace function public.cvl_audit_pages(summary jsonb) returns bigint
language sql immutable set search_path = '' as $$
  select least(
    coalesce((summary ->> 'rows')::bigint, 0),
    coalesce((summary -> 'run' -> 'config' ->> 'maxPages')::bigint, (summary ->> 'rows')::bigint, 0))
$$;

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
        and j.finished_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
        and (except_job is null or j.id <> except_job)), 0)
  )::bigint
$$;

create or replace function public.cvl_account_pages_left(acct uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select case when a.pages is null then null else greatest(0, a.pages - public.cvl_account_pages_used(acct))::bigint end
    from (select public.cvl_account_pages_per_month(acct) as pages) a
$$;

create or replace function cvl_meter_audit_pages() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  pages bigint;
  acct uuid;
  allowance integer;
  free_left bigint := 0;
begin
  if new.provider is distinct from 'spider' or new.source is distinct from 'app'
     or new.status <> 'done' or old.status = 'done'
     or coalesce(new.counts_against_quota, true) = false then
    return null;
  end if;
  pages := public.cvl_audit_pages(new.summary);
  select w.billing_account_id into acct from public.workspaces w where w.id = new.workspace_id;
  if acct is not null then
    allowance := public.cvl_account_pages_per_month(acct);
    if allowance is not null then
      free_left := greatest(0, allowance - public.cvl_account_pages_used(acct, new.id, null));
    end if;
  end if;
  perform public.cvl_post_metered_spend(new.workspace_id, greatest(0, pages - free_left), 'crawl-pages');
  return null;
end $$;

revoke execute on function public.cvl_account_pages_per_month(uuid) from public;
revoke execute on function public.cvl_account_pages_used(uuid, uuid, uuid) from public;
revoke execute on function public.cvl_account_pages_left(uuid) from public;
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
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.cvl_account_pages_per_month(uuid) from anon, authenticated;
    revoke execute on function public.cvl_account_pages_used(uuid, uuid, uuid) from anon, authenticated;
    revoke execute on function public.cvl_account_pages_left(uuid) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function public.cvl_account_pages_left(uuid) to cvl_dashboard;
    grant execute on function public.cvl_account_pages_per_month(uuid) to cvl_dashboard;
    grant execute on function public.cvl_account_pages_used(uuid, uuid, uuid) to cvl_dashboard;
  end if;
end $$;
