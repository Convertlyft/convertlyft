set local lock_timeout = '2s';

create or replace function public.job_runs_prune(p_before timestamptz, p_limit integer)
returns integer
language sql
security definer
set search_path = ''
as $$
  with recursive jobs as (
    (select j.job from public.job_runs j order by j.job limit 1)
    union all
    select (select j.job from public.job_runs j where j.job > jobs.job order by j.job limit 1) from jobs where jobs.job is not null
  ),
  cut as (
    select least(coalesce(p_before, pg_catalog.now()), pg_catalog.now() - interval '30 days') as t,
           greatest(1, least(coalesce(p_limit, 1000), 1000)) as n
  ),
  keep as (
    select k.id from jobs cross join lateral (
      select j.id from public.job_runs j where j.job = jobs.job order by j.ran_at desc, j.id desc limit 2) k
    union
    select k.id from jobs cross join lateral (
      select j.id from public.job_runs j where j.job = jobs.job and j.outcome = 'ok' order by j.ran_at desc, j.id desc limit 1) k
  ),
  old as (
    select o.id, o.ran_at from jobs cross join cut cross join lateral (
      select j.id, j.ran_at from public.job_runs j where j.job = jobs.job and j.ran_at < cut.t order by j.ran_at, j.id limit cut.n) o
  ),
  gone as (
    delete from public.job_runs
     where id in (select old.id from old where not exists (select 1 from keep k where k.id = old.id)
                  order by old.ran_at, old.id limit (select n from cut))
    returning 1
  )
  select pg_catalog.count(*)::integer from gone
$$;
revoke execute on function public.job_runs_prune(timestamptz, integer) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.job_runs_prune(timestamptz, integer) from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke execute on function public.job_runs_prune(timestamptz, integer) from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant execute on function public.job_runs_prune(timestamptz, integer) to cvl_cron;
  end if;
end $$;
