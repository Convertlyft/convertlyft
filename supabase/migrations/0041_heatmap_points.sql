alter table workspaces add column if not exists heatmap_enabled boolean not null default false;

create table if not exists heatmap_points (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  session_id    text not null,
  path          text not null,
  x_pct         real not null,
  y_pct         real not null,
  viewport_w    integer not null,
  viewport_h    integer not null,
  device        text not null,
  element_chain text,
  occurred_at   timestamptz not null,
  received_at   timestamptz not null default now()
);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'heatmap_points_device_check'
  ) then
    alter table heatmap_points add constraint heatmap_points_device_check
      check (device in ('desktop', 'mobile'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'heatmap_points_pct_check'
  ) then
    alter table heatmap_points add constraint heatmap_points_pct_check
      check (x_pct >= 0 and x_pct <= 100 and y_pct >= 0 and y_pct <= 100);
  end if;
end $$;

create index if not exists idx_heatmap_points_ws_path
  on heatmap_points (workspace_id, path, device, occurred_at desc);
create index if not exists idx_heatmap_points_ws_session
  on heatmap_points (workspace_id, session_id);

alter table heatmap_points enable row level security;
