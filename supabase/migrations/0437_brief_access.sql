set lock_timeout = '3s';
set statement_timeout = '30s';

create table if not exists public.brief_access (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  brief_id     uuid not null references public.seo_briefs (id) on delete cascade,
  email        text not null check (length(email) between 3 and 320 and email = lower(email)),
  user_id      uuid references auth.users (id) on delete cascade,
  invited_by   uuid references auth.users (id) on delete set null,
  token_hash   text not null unique,
  status       text not null default 'invited' check (status in ('invited', 'accepted', 'revoked')),
  expires_at   timestamptz not null default now() + interval '7 days',
  accepted_at  timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now(),
  check ((status = 'accepted') = (user_id is not null and accepted_at is not null))
);
create unique index if not exists brief_access_one_live on public.brief_access (brief_id, email) where status <> 'revoked';
create index if not exists brief_access_reader on public.brief_access (user_id, brief_id) where status = 'accepted';
alter table public.brief_access enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.brief_access from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.brief_access to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id, user_id, email, invited_by), update (invited_by), delete on table public.brief_access to cvl_eraser;
  end if;
end $$;
