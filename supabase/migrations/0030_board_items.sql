create table if not exists board_items (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references workspaces (id) on delete cascade,
  source            text not null,
  ref               text not null,
  title             text,
  path              text,
  status            text not null default 'open',
  opened_at         timestamptz not null default now(),
  status_changed_at timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  unique (workspace_id, source, ref)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'board_items_source_check') then
    alter table board_items add constraint board_items_source_check
      check (source in ('errors', 'digest', 'performance', 'you'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'board_items_status_check') then
    alter table board_items add constraint board_items_status_check
      check (status in ('open', 'investigating', 'fix_in_review', 'measuring', 'resolved'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'board_items_title_check') then
    alter table board_items add constraint board_items_title_check
      check ((source = 'you') = (title is not null));
  end if;
end $$;

create index if not exists idx_board_items_ws on board_items (workspace_id);

alter table board_items enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'board_items'
      and policyname = 'members read own board items'
  ) then
    create policy "members read own board items"
      on board_items for select
      using (is_workspace_member(workspace_id));
  end if;
end $$;
