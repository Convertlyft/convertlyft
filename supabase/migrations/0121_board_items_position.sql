alter table board_items add column if not exists sort_order integer not null default 0;

create index if not exists idx_board_items_ws_status_order
  on board_items (workspace_id, status, sort_order);
