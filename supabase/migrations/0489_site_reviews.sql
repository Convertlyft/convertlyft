set local lock_timeout = '3s';
set local statement_timeout = '60s';

create table if not exists site_reviews (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  kind         text not null check (kind in ('monthly', 'weekly', 'custom')),
  period_from  date not null,
  period_to    date not null,
  status       text not null default 'queued' check (status in ('queued', 'making', 'ready', 'failed', 'skipped')),
  depth        text check (depth is null or depth in ('full', 'traffic_search', 'search_intel')),
  reason       text,
  object_path  text,
  bytes        integer,
  pages        smallint,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  emailed_at   timestamptz,
  check (period_to >= period_from),
  check (status <> 'ready' or object_path is not null),
  constraint site_reviews_object_path_own
    check (object_path is null or object_path = workspace_id::text || '/' || id::text || '.pdf')
);
create unique index if not exists site_reviews_one_per_range on site_reviews (workspace_id, kind, period_from, period_to)
  where status <> 'failed';
create index if not exists site_reviews_ws_created on site_reviews (workspace_id, created_at desc);
create index if not exists site_reviews_queued on site_reviews (created_at) where status = 'queued';
alter table site_reviews enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.site_reviews from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert on table public.site_reviews to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update on table public.site_reviews to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id, created_by), delete, update (created_by) on table public.site_reviews to cvl_eraser;
  end if;
end $$;

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'storage' and table_name = 'buckets'
  ) then
    insert into storage.buckets (id, name, public)
    values ('reviews', 'reviews', false)
    on conflict (id) do update set public = false;
  end if;
end $$;
