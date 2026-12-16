set lock_timeout = '3s';
set statement_timeout = '60s';

create table if not exists session_paths (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  session_id   text not null,
  path         text not null,
  primary key (workspace_id, session_id, path)
);
alter table session_paths enable row level security;

alter table public.sessions add column if not exists had_pageview boolean not null default false;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.session_paths from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.session_paths to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id, session_id, path), delete on table public.session_paths to cvl_eraser;
    grant select (had_pageview) on table public.sessions to cvl_eraser;
  end if;
end $$;
