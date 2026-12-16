create table if not exists public.job_leases (
  job         text primary key,
  holder      text not null,
  expires_at  timestamptz not null,
  claimed_at  timestamptz not null default now()
);
alter table public.job_leases enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.job_leases from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on table public.job_leases from cvl_cron;
    grant select, insert, update, delete on table public.job_leases to cvl_cron;
  end if;
end $$;
