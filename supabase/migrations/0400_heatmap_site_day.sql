create table if not exists public.heatmap_site_day (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day          date not null,
  points       integer not null default 0 check (points >= 0),
  rate         real not null default 1 check (rate >= 0 and rate <= 1),
  capped       boolean not null default false,
  primary key (workspace_id, day)
);

alter table public.heatmap_site_day enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.heatmap_site_day from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.heatmap_site_day to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, delete on table public.heatmap_site_day to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.heatmap_site_day to cvl_eraser;
  end if;
end $$;
