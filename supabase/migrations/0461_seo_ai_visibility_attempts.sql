set lock_timeout = '3s';
set statement_timeout = '60s';

create table if not exists seo_ai_visibility_attempts (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  attempted_on date not null,
  created_at   timestamptz not null default now()
);
create index if not exists seo_ai_visibility_attempts_ws_day on seo_ai_visibility_attempts (workspace_id, attempted_on);
comment on table seo_ai_visibility_attempts is
  'Failed automatic AI-visibility reads, one row each (0461): the monthly read cools down on them.';
alter table seo_ai_visibility_attempts enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table seo_ai_visibility_attempts from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert on table public.seo_ai_visibility_attempts to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.seo_ai_visibility_attempts to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.seo_ai_visibility_attempts to cvl_eraser;
  end if;
end $$;
