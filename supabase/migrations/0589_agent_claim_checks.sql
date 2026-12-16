set local lock_timeout = '3s';
set local statement_timeout = '30s';

create table if not exists agent_claim_checks (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references workspaces(id) on delete cascade,
  at             timestamptz not null default now(),
  held           boolean not null,
  rule_code      text check (rule_code is null or (rule_code <> '' and length(rule_code) <= 64)),
  mode           text not null check (mode in ('receipts', 'site')),
  sentences      integer not null check (sentences >= 1),
  held_sentences integer not null check (held_sentences >= 0 and held_sentences <= sentences),
  evidence       integer not null check (evidence >= 0),
  check ((held and rule_code is null) or (not held and rule_code is not null))
);

create index if not exists agent_claim_checks_newest on agent_claim_checks (workspace_id, at desc);

alter table agent_claim_checks enable row level security;

create or replace function public.agent_claim_checks_prune(p_before timestamptz, p_limit integer)
returns integer
language sql
security definer
set search_path = ''
as $$
  with cut as (
    select least(coalesce(p_before, pg_catalog.now()), pg_catalog.now() - interval '90 days') as t,
           greatest(1, least(coalesce(p_limit, 1000), 1000)) as n
  ),
  gone as (
    delete from public.agent_claim_checks
     where id in (select c.id from public.agent_claim_checks c, cut where c.at < cut.t order by c.at, c.id limit (select n from cut))
    returning 1
  )
  select pg_catalog.count(*)::integer from gone
$$;
revoke execute on function public.agent_claim_checks_prune(timestamptz, integer) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table agent_claim_checks from anon, authenticated;
    revoke execute on function public.agent_claim_checks_prune(timestamptz, integer) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke execute on function public.agent_claim_checks_prune(timestamptz, integer) from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant execute on function public.agent_claim_checks_prune(timestamptz, integer) to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.agent_claim_checks to cvl_eraser;
  end if;
end $$;

comment on table agent_claim_checks is
  'CVL-846 S25: one row per cvl_check_claim result (counts and codes, never the sentence); 90 days, pruned by agent_claim_checks_prune() from the rollup job.';
