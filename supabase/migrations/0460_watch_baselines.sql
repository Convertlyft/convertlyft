create table if not exists public.watch_baselines (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day          date not null,
  kind         text not null check (kind in ('resource_seen', 'lcp', 'bots')),
  data         jsonb not null,
  computed_at  timestamptz not null default now(),
  primary key (workspace_id, day, kind)
);

alter table public.watch_baselines enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.watch_baselines from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update, delete on table public.watch_baselines to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.watch_baselines to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.watch_baselines to cvl_eraser;
  end if;
end $$;
