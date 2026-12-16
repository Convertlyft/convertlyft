create table if not exists public.rollup_lcp_day (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day          date not null,
  path         text not null,
  lcp          double precision not null,
  n            integer not null,
  primary key (workspace_id, day, path, lcp)
);

alter table public.rollup_lcp_day enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.rollup_lcp_day from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update, delete on table public.rollup_lcp_day to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.rollup_lcp_day to cvl_eraser;
  end if;
end $$;
