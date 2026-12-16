create table if not exists public.rollup_vitals_day (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day          date not null,
  path         text not null,
  metric       text not null check (metric in ('lcp', 'cls', 'inp', 'from')),
  value        double precision not null,
  n            integer not null,
  primary key (workspace_id, day, path, metric, value)
);

create unique index if not exists rollup_vitals_day_marker on public.rollup_vitals_day (workspace_id) where metric = 'from';

alter table public.rollup_vitals_day enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.rollup_vitals_day from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update, delete on table public.rollup_vitals_day to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.rollup_vitals_day to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.rollup_vitals_day to cvl_eraser;
  end if;
end $$;
