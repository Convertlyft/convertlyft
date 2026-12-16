create table if not exists rollup_daily_events_next (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  day          date not null,
  event_key    text not null,
  events       int not null,
  visitors     int not null,
  sessions     int not null
);
create unique index if not exists rollup_daily_events_next_key
  on rollup_daily_events_next (workspace_id, day, event_key);

create table if not exists rollup_daily_stage_visitors_next (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  funnel_id    uuid,
  stage_id     uuid not null,
  day          date not null,
  visitors     int not null
);
create unique index if not exists rollup_daily_stage_visitors_next_key
  on rollup_daily_stage_visitors_next (workspace_id, funnel_id, stage_id, day) nulls not distinct;
create index if not exists rollup_daily_stage_visitors_next_day
  on rollup_daily_stage_visitors_next (workspace_id, day);

create table if not exists rollup_daily_paths_next (
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  day              date not null,
  path             text not null,
  channel          text not null,
  sessions         int not null,
  engaged_ms_total bigint not null,
  conversions      int not null,
  crashes          int not null
);
create unique index if not exists rollup_daily_paths_next_key
  on rollup_daily_paths_next (workspace_id, day, path, channel);

create table if not exists rollup_daily_state (
  workspace_id uuid primary key references workspaces (id) on delete cascade,
  through      timestamptz not null,
  updated_at   timestamptz not null default now()
);

create table if not exists rollup_daily_dirty (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  day          date not null,
  marked_at    timestamptz not null default clock_timestamp(),
  primary key (workspace_id, day)
);

alter table rollup_daily_events_next enable row level security;
alter table rollup_daily_stage_visitors_next enable row level security;
alter table rollup_daily_paths_next enable row level security;
alter table rollup_daily_state enable row level security;
alter table rollup_daily_dirty enable row level security;

insert into rollup_daily_events_next (workspace_id, day, event_key, events, visitors, sessions)
select workspace_id,
       (received_at at time zone 'UTC')::date as day,
       event_key,
       count(*)::int,
       count(distinct visitor_id)::int,
       count(distinct session_id)::int
from events_v2 e
where not is_internal
  and e.workspace_id in (select w.id from workspaces w
                          where not exists (select 1 from rollup_daily_state s where s.workspace_id = w.id))
group by 1, 2, 3;

insert into rollup_daily_stage_visitors_next (workspace_id, funnel_id, stage_id, day, visitors)
select workspace_id,
       funnel_id,
       stage_id,
       (received_at at time zone 'UTC')::date as day,
       count(distinct visitor_id)::int
from events_v2 e
where stage_id is not null
  and not is_internal
  and e.workspace_id in (select w.id from workspaces w
                          where not exists (select 1 from rollup_daily_state s where s.workspace_id = w.id))
group by 1, 2, 3, 4;

insert into rollup_daily_paths_next (workspace_id, day, path, channel, sessions, engaged_ms_total, conversions, crashes)
select workspace_id,
       (started_at at time zone 'UTC')::date as day,
       entry_path as path,
       coalesce(entry_channel, 'unknown') as channel,
       count(*)::int,
       coalesce(sum(engaged_ms), 0)::bigint,
       count(*) filter (where converted)::int,
       count(*) filter (where crashed)::int
from sessions ss
where not is_internal
  and entry_path is not null
  and ss.workspace_id in (select w.id from workspaces w
                           where not exists (select 1 from rollup_daily_state s where s.workspace_id = w.id))
group by 1, 2, 3, 4;

insert into rollup_daily_state (workspace_id, through)
select w.id, now() - interval '5 minutes' from workspaces w
where not exists (select 1 from rollup_daily_state s where s.workspace_id = w.id);

do $$
begin
  revoke all on rollup_daily_events_next, rollup_daily_stage_visitors_next, rollup_daily_paths_next,
    rollup_daily_state, rollup_daily_dirty from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on rollup_daily_events_next, rollup_daily_stage_visitors_next, rollup_daily_paths_next,
      rollup_daily_state, rollup_daily_dirty from cvl_dashboard;
    grant select on rollup_daily_events_next, rollup_daily_stage_visitors_next, rollup_daily_paths_next to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on rollup_daily_events_next, rollup_daily_stage_visitors_next, rollup_daily_paths_next,
      rollup_daily_state, rollup_daily_dirty from cvl_cron;
    grant select, insert, update, delete on rollup_daily_events_next, rollup_daily_stage_visitors_next,
      rollup_daily_paths_next, rollup_daily_state to cvl_cron;
    grant select, delete on rollup_daily_dirty to cvl_cron;
  end if;
end $$;
