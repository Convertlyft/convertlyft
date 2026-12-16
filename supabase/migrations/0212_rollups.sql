create table if not exists rollup_state (
  workspace_id     uuid primary key references workspaces (id) on delete cascade,
  tz               text not null,
  events_v         int not null,
  sessions_v       int not null,
  status           text not null check (status in ('building', 'ready')),
  build_as_of      timestamptz,
  build_next_day   date,
  events_wm        timestamptz,
  heatmap_wm       timestamptz,
  sessions_through date,
  updated_at       timestamptz not null default now()
);

create table if not exists rollup_session_day (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  day           date not null,
  grain         text not null,
  entry_channel text,
  ai_tag        boolean,
  device        text,
  has_click     boolean,
  utm_source    text,
  utm_campaign  text,
  path          text,
  sessions      int not null,
  conversions   int not null default 0,
  crashed       int not null default 0,
  engaged_pos   int not null default 0,
  engaged_sum   bigint not null default 0,
  engaged_cnt   int not null default 0,
  utm_tagged    int not null default 0,
  ids           bigint[],
  ids_cut       boolean not null default false
);
create unique index if not exists rollup_session_day_key on rollup_session_day
  (workspace_id, grain, day, entry_channel, ai_tag, device, has_click, utm_source, utm_campaign, path) nulls not distinct;

create table if not exists rollup_day (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  grain        text not null,
  day          date not null,
  k1           text,
  k2           text,
  k3           text,
  n            bigint not null default 0,
  m            bigint not null default 0,
  ids          bigint[],
  ids_cut      boolean not null default false,
  latest       jsonb
);
create unique index if not exists rollup_day_key on rollup_day (workspace_id, grain, day, k1, k2, k3) nulls not distinct;

alter table rollup_state enable row level security;
alter table rollup_session_day enable row level security;
alter table rollup_day enable row level security;

do $$
begin
  revoke all on rollup_state, rollup_session_day, rollup_day from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on rollup_state, rollup_session_day, rollup_day from cvl_dashboard;
    grant select on rollup_state, rollup_session_day, rollup_day to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on rollup_state, rollup_session_day, rollup_day from cvl_local_ro;
    grant select, insert, update, delete on rollup_state, rollup_session_day, rollup_day to cvl_local_ro;
  end if;
end $$;
