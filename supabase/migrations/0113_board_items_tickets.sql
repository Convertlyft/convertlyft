alter table board_items add column if not exists stable_key   text;
alter table board_items add column if not exists severity     text;
alter table board_items add column if not exists body         text;
alter table board_items add column if not exists detail       jsonb not null default '[]'::jsonb;
alter table board_items add column if not exists metric       jsonb;
alter table board_items add column if not exists context      text;
alter table board_items add column if not exists history      jsonb not null default '[]'::jsonb;
alter table board_items add column if not exists completed_at timestamptz;
alter table board_items add column if not exists archived_at  timestamptz;

update board_items set title = ref
 where title is null or length(trim(title)) = 0;

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'board_items_status_check') then
    alter table board_items drop constraint board_items_status_check;
  end if;
  alter table board_items add constraint board_items_status_check
    check (status in ('open', 'investigating', 'fix_in_review', 'measuring', 'resolved',
                      'todo', 'inprogress', 'completed'));

  if exists (select 1 from pg_constraint where conname = 'board_items_source_check') then
    alter table board_items drop constraint board_items_source_check;
  end if;
  alter table board_items add constraint board_items_source_check
    check (source in ('errors', 'digest', 'performance', 'you',
                      'insight', 'analytics', 'friction', 'health', 'manual'));

  if exists (select 1 from pg_constraint where conname = 'board_items_title_check') then
    alter table board_items drop constraint board_items_title_check;
  end if;
  alter table board_items add constraint board_items_title_check
    check (title is not null and length(title) > 0);

  if not exists (select 1 from pg_constraint where conname = 'board_items_stable_key_check') then
    alter table board_items add constraint board_items_stable_key_check
      check ((source = 'insight') = (stable_key is not null));
  end if;
end $$;

create index if not exists idx_board_items_ws_status on board_items (workspace_id, status);
create index if not exists idx_board_items_stable_key on board_items (workspace_id, stable_key)
  where stable_key is not null;
