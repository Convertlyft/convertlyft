create table if not exists gsc_sitemap_submissions (
  id            uuid not null primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  environment   text not null,
  site_url      text not null,
  feedpath      text not null,
  actor_kind     text not null check (actor_kind in ('person', 'token')),
  actor_user_id  uuid,
  actor_token_id text,
  result        text not null check (result in ('submitted', 'needs_write_access', 'refused', 'failed')),
  detail        text,
  created_at    timestamptz not null default now()
);

create index if not exists idx_gsc_sitemap_submissions_ws
  on gsc_sitemap_submissions (workspace_id, created_at desc);

create table if not exists gsc_sitemap_status (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  environment   text not null,
  site_url      text not null,
  path          text not null,
  state         jsonb not null,
  checked_at    timestamptz not null default now(),
  primary key (workspace_id, environment, site_url, path)
);

alter table gsc_sitemap_submissions enable row level security;
alter table gsc_sitemap_status enable row level security;

do $$
begin
  revoke all on gsc_sitemap_submissions from anon, authenticated;
  revoke all on gsc_sitemap_status from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on gsc_sitemap_submissions from cvl_dashboard;
    grant select, insert, update, delete on gsc_sitemap_submissions to cvl_dashboard;
    revoke all on gsc_sitemap_status from cvl_dashboard;
    grant select, insert, update, delete on gsc_sitemap_status to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on gsc_sitemap_status to cvl_eraser;
    grant select (actor_user_id, workspace_id), update (actor_user_id), delete on gsc_sitemap_submissions to cvl_eraser;
  end if;
end $$;
