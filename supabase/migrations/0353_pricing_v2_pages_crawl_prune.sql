do $m$ begin
  if to_regclass('public.price_book_settings') is not null then
    alter table public.price_book_settings add column if not exists pricing_v2 boolean not null default false;
    comment on column public.price_book_settings.pricing_v2 is
      'The database twin of CVL_PRICING_V2 (0353): the crawl meter''s triggers read pages checked a month from '
      'pricing v2 (cvl_v2_pages_per_month) when true. Set together with the environment switch at launch (V9).';
  end if;
end $m$;

create or replace function public.cvl_pricing_v2_on() returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  return coalesce((select (to_jsonb(s) ->> 'pricing_v2')::boolean from public.price_book_settings s where s.id), false);
end $$;

create or replace function public.cvl_v2_pages_per_month(plan text, visits integer) returns integer
language sql immutable set search_path = '' as $$
  select case plan
    when 'free' then 5000
    when 'pro' then case visits
      when 10000 then 10000
      when 25000 then 25000
      when 50000 then 50000
      when 100000 then 50000
      when 250000 then 125000
      when 500000 then 200000
      else 10000 end
    else null end
$$;

create or replace function public.cvl_account_pages_per_month(acct uuid, v2 boolean) returns integer
language plpgsql stable security definer set search_path = '' as $$
declare
  v2_pages integer;
begin
  if v2 then
    select public.cvl_v2_pages_per_month(public.cvl_effective_plan(acct), a.plan_visits) into v2_pages
      from public.billing_accounts a where a.id = acct;
    if v2_pages is not null then
      return v2_pages;
    end if;
  end if;
  return (select p.pages_per_month
    from public.price_book_plans p
    join public.billing_accounts a on a.id = acct
   where p.version = public.cvl_account_price_version(acct)
     and p.plan = public.cvl_effective_plan(acct)
   order by (coalesce(p.step_visits, 0) = coalesce(a.plan_visits, 0)) desc, coalesce(p.step_visits, 0)
   limit 1);
end $$;

create or replace function public.cvl_account_pages_per_month(acct uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select public.cvl_account_pages_per_month(acct, public.cvl_pricing_v2_on())
$$;

create or replace function public.cvl_account_pages_left(acct uuid, v2 boolean) returns bigint
language sql stable security definer set search_path = '' as $$
  select case when a.pages is null then null else greatest(0, a.pages - public.cvl_account_pages_used(acct))::bigint end
    from (select public.cvl_account_pages_per_month(acct, v2) as pages) a
$$;

create or replace function public.cvl_account_pages_left(acct uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select public.cvl_account_pages_left(acct, public.cvl_pricing_v2_on())
$$;

create or replace function public.cvl_crawl_run_prune_plan(keep integer default 3)
returns table (workspace_id uuid, run_id text, status text, started_at text, pages bigint, verdict text)
language sql stable security definer set search_path = '' as $$
  with site_runs as (
    select w.id as ws, r.id as rid, r.status as st, r.started_at as at, coalesce(r.pages_crawled, 0)::bigint as pg,
           row_number() over (partition by w.id order by r.started_at desc, r.id desc) as rn
      from spider.runs r
      join public.workspaces w on w.id::text = lower(r.tenant)
  ), latest_done as (
    select distinct on (s.ws) s.ws, s.rid from site_runs s where s.st = 'done' order by s.ws, s.at desc, s.rid desc
  )
  select s.ws, s.rid, s.st, s.at, s.pg,
    case
      when s.st not in ('done', 'failed', 'cancelled')
        or exists (select 1 from spider.crawl_jobs j where j.run_id = s.rid)
        or exists (select 1 from public.seo_audit_runs a where a.workspace_id = s.ws and a.task_id = s.rid and a.status not in ('done', 'failed'))
        or exists (select 1 from public.crawl_jobs c where c.workspace_id = s.ws and c.run_id = s.rid and c.status = 'running')
        then 'in_progress'
      when s.rn <= greatest(keep, 1) then 'recent'
      when exists (select 1 from latest_done d where d.rid = s.rid) then 'latest_done'
      when exists (select 1 from public.page_types p where p.workspace_id = s.ws and p.run_id = s.rid)
        or exists (select 1 from public.page_type_crawl_asks k where k.workspace_id = s.ws and k.run_id = s.rid)
        or exists (select 1 from public.page_type_runs t where t.workspace_id = s.ws and t.run_id = s.rid and t.status in ('queued', 'running'))
        or exists (select 1 from public.form_purposes f where f.workspace_id = s.ws and f.run_id = s.rid)
        or exists (select 1 from public.content_drafts d where d.workspace_id = s.ws and d.run_id = s.rid and d.status = 'draft')
        then 'referenced'
      else 'prune'
    end
    from site_runs s
   order by s.ws, s.at desc, s.rid desc
$$;

create or replace function public.cvl_crawl_run_prune_step(p_run text, p_limit integer default 1000, keep integer default 3)
returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  lim integer := least(greatest(coalesce(p_limit, 1000), 1), 5000);
  child record;
  n integer;
begin
  if not exists (select 1 from public.cvl_crawl_run_prune_plan(keep) p where p.run_id = p_run and p.verdict = 'prune') then
    return 0;
  end if;
  for child in
    select format('%I.%I', n2.nspname, c.relname) as tbl, a.attname as col
      from pg_constraint k
      join pg_class c on c.oid = k.conrelid
      join pg_namespace n2 on n2.oid = c.relnamespace
      join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
     where k.contype = 'f' and k.confrelid = 'spider.runs'::regclass and cardinality(k.conkey) = 1
     order by c.relname
  loop
    execute format(
      'with d as (delete from %1$s where ctid = any(array(select ctid from %1$s where %2$I = $1 limit $2)) returning 1) select count(*)::int from d',
      child.tbl, child.col) using p_run, lim into n;
    if n > 0 then
      return n;
    end if;
  end loop;
  delete from spider.runs r where r.id = p_run;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.cvl_pricing_v2_on() from public;
revoke execute on function public.cvl_account_pages_per_month(uuid, boolean) from public;
revoke execute on function public.cvl_account_pages_left(uuid, boolean) from public;
revoke execute on function public.cvl_account_pages_per_month(uuid) from public;
revoke execute on function public.cvl_account_pages_left(uuid) from public;
revoke execute on function public.cvl_crawl_run_prune_plan(integer) from public;
revoke execute on function public.cvl_crawl_run_prune_step(text, integer, integer) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.cvl_pricing_v2_on() from anon, authenticated;
    revoke execute on function public.cvl_account_pages_per_month(uuid, boolean) from anon, authenticated;
    revoke execute on function public.cvl_account_pages_left(uuid, boolean) from anon, authenticated;
    revoke execute on function public.cvl_crawl_run_prune_plan(integer) from anon, authenticated;
    revoke execute on function public.cvl_crawl_run_prune_step(text, integer, integer) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function public.cvl_pricing_v2_on() to cvl_dashboard;
    grant execute on function public.cvl_account_pages_per_month(uuid, boolean) to cvl_dashboard;
    grant execute on function public.cvl_account_pages_left(uuid, boolean) to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant execute on function public.cvl_crawl_run_prune_plan(integer) to cvl_cron;
    grant execute on function public.cvl_crawl_run_prune_step(text, integer, integer) to cvl_cron;
  end if;
end $$;
