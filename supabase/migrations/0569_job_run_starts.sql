set local lock_timeout = '2s';

create table if not exists public.job_run_starts (
  id          bigserial   primary key,
  job         text        not null,
  service     text        not null,
  run_id      text        not null,
  attempt     integer     not null default 1,
  started_at  timestamptz not null default now()
);
create index if not exists job_run_starts_job_started_idx on public.job_run_starts (job, started_at desc);
comment on table public.job_run_starts is
  'One row when a scheduled run starts (scripts/run-job.ts); a start with no job_runs row after it, past its lost-after time, is a lost run (0569, CVL-633).';
alter table public.job_run_starts enable row level security;

create or replace function public.job_run_starts_prune(p_before timestamptz, p_limit integer)
returns integer
language sql
security definer
set search_path = ''
as $$
  with cut as (
    select least(coalesce(p_before, pg_catalog.now()), pg_catalog.now() - interval '30 days') as t,
           greatest(1, least(coalesce(p_limit, 1000), 1000)) as n
  ),
  gone as (
    delete from public.job_run_starts
     where id in (select s.id from public.job_run_starts s, cut where s.started_at < cut.t order by s.started_at, s.id limit (select n from cut))
    returning 1
  )
  select pg_catalog.count(*)::integer from gone
$$;
revoke execute on function public.job_run_starts_prune(timestamptz, integer) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.job_run_starts from anon, authenticated;
    revoke all on sequence public.job_run_starts_id_seq from anon, authenticated;
    revoke execute on function public.job_run_starts_prune(timestamptz, integer) from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke execute on function public.job_run_starts_prune(timestamptz, integer) from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant insert, select on table public.job_run_starts to cvl_cron;
    grant usage on sequence public.job_run_starts_id_seq to cvl_cron;
    grant execute on function public.job_run_starts_prune(timestamptz, integer) to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select on table public.job_run_starts to cvl_admin;
  end if;
end $$;
