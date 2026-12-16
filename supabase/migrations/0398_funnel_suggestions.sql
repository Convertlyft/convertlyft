set lock_timeout = '3s';
set statement_timeout = '60s';

create table if not exists funnel_suggestions (
  workspace_id  uuid primary key references workspaces (id) on delete cascade,
  result        jsonb not null check (jsonb_typeof(result) = 'object'),
  worked_out_at timestamptz not null default now()
);
alter table funnel_suggestions enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.funnel_suggestions from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table public.funnel_suggestions to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update, delete on table public.funnel_suggestions to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.funnel_suggestions to cvl_eraser;
  end if;
end $$;
