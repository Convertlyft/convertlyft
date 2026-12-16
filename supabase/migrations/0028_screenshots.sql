create table if not exists screenshots (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  path         text not null,
  device       text not null,
  status       text not null default 'pending',
  storage_path text,
  viewport_w   int,
  viewport_h   int,
  captured_at  timestamptz,
  attempted_at timestamptz,
  consecutive_failures int not null default 0,
  last_error   text,
  primary key (workspace_id, path, device)
);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'screenshots_device_check'
  ) then
    alter table screenshots add constraint screenshots_device_check
      check (device in ('desktop', 'mobile'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'screenshots_status_check'
  ) then
    alter table screenshots add constraint screenshots_status_check
      check (status in ('pending', 'captured', 'failed'));
  end if;
end $$;

create index if not exists idx_screenshots_ws_status on screenshots (workspace_id, status);

alter table screenshots enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'screenshots'
      and policyname = 'members read own screenshots'
  ) then
    create policy "members read own screenshots"
      on screenshots for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'storage' and table_name = 'buckets'
  ) then
    insert into storage.buckets (id, name, public)
    values ('screenshots', 'screenshots', false)
    on conflict (id) do update set public = false;
  end if;
end $$;
