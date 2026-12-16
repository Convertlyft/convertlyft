create table if not exists rollup_hour (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  grain        text not null,
  hour         timestamp not null,
  k1           text,
  k2           text,
  k3           text,
  n            bigint not null default 0,
  m            bigint not null default 0,
  ids          bigint[],
  ids_cut      boolean not null default false,
  latest       jsonb
);
create unique index if not exists rollup_hour_key on rollup_hour (workspace_id, grain, hour, k1, k2, k3) nulls not distinct;
create index if not exists rollup_hour_by_hour on rollup_hour (workspace_id, hour);

create table if not exists rollup_session_hour (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  hour          timestamp not null,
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
create unique index if not exists rollup_session_hour_key on rollup_session_hour
  (workspace_id, grain, hour, entry_channel, ai_tag, device, has_click, utm_source, utm_campaign, path) nulls not distinct;
create index if not exists rollup_session_hour_by_hour on rollup_session_hour (workspace_id, hour);

create table if not exists rollup_heat_hour (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  hour         timestamp not null,
  path         text not null,
  device       text,
  channel      text,
  campaign     text,
  is_returning boolean not null,
  country      text,
  kind         text not null check (kind in ('click', 'rage', 'dead', 'first', 'error')),
  el           text not null,
  bx           smallint not null check (bx between 0 and 63),
  by           smallint not null check (by between 0 and 63),
  n            int not null
);
create unique index if not exists rollup_heat_hour_key on rollup_heat_hour
  (workspace_id, hour, path, device, channel, campaign, is_returning, country, kind, el, bx, by) nulls not distinct;
create index if not exists rollup_heat_hour_page on rollup_heat_hour (workspace_id, path, hour);

alter table rollup_hour enable row level security;
alter table rollup_session_hour enable row level security;
alter table rollup_heat_hour enable row level security;

do $$
begin
  revoke all on rollup_hour, rollup_session_hour, rollup_heat_hour from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on rollup_hour, rollup_session_hour, rollup_heat_hour from cvl_dashboard;
    grant select on rollup_hour, rollup_session_hour, rollup_heat_hour to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on rollup_hour, rollup_session_hour, rollup_heat_hour from cvl_cron;
    grant select, insert, update, delete on rollup_hour, rollup_session_hour, rollup_heat_hour to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on rollup_hour, rollup_session_hour, rollup_heat_hour from cvl_eraser;
    grant select (workspace_id), delete on rollup_hour, rollup_session_hour, rollup_heat_hour to cvl_eraser;
  end if;
end $$;
