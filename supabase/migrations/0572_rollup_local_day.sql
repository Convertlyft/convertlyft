create table if not exists rollup_local_day (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  zone         text not null,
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
create unique index if not exists rollup_local_day_key on rollup_local_day (workspace_id, zone, grain, hour, k1, k2, k3) nulls not distinct;
create index if not exists rollup_local_day_by_hour on rollup_local_day (workspace_id, hour);

create table if not exists rollup_local_day_state (
  workspace_id uuid primary key references workspaces (id) on delete cascade,
  zone         text not null,
  days_hi      timestamp,
  built_at     timestamptz
);

create table if not exists rollup_local_day_dirty (
  id           bigserial primary key,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  hour         timestamp not null,
  marked_at    timestamptz not null default clock_timestamp()
);
create index if not exists rollup_local_day_dirty_ws on rollup_local_day_dirty (workspace_id, hour);

create or replace function rollup_local_day_forget(p_rows jsonb) returns void
language sql security definer set search_path = public, pg_temp
as $$
  delete from rollup_local_day d
   using (select distinct (x->>'w')::uuid w, (x->>'h')::timestamp h from jsonb_array_elements(p_rows) x) c
   where d.workspace_id = c.w and d.hour <= c.h and d.hour > c.h - interval '26 hours'
     and c.h < ((((((d.hour at time zone 'UTC') at time zone d.zone)::date + 1)::timestamp at time zone d.zone)) at time zone 'UTC');
$$;

create or replace function rollup_hour_mark_day() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_now  timestamp := date_trunc('hour', now() at time zone 'UTC');
  v_rows jsonb;
begin
  if tg_op = 'DELETE' then
    select jsonb_agg(jsonb_build_object('w', workspace_id, 'h', hour)) into v_rows
      from (select distinct o.workspace_id, o.hour from old_rows o where o.hour > '-infinity'::timestamp and o.hour < v_now
              and exists (select 1 from rollup_local_day_state s where s.workspace_id = o.workspace_id)) c;
  else
    select jsonb_agg(jsonb_build_object('w', workspace_id, 'h', hour)) into v_rows
      from (select distinct n.workspace_id, n.hour from new_rows n where n.hour > '-infinity'::timestamp and n.hour < v_now
              and exists (select 1 from rollup_local_day_state s where s.workspace_id = n.workspace_id)) c;
  end if;
  if v_rows is null then
    return null;
  end if;
  insert into rollup_local_day_dirty (workspace_id, hour)
  select (x->>'w')::uuid, (x->>'h')::timestamp from jsonb_array_elements(v_rows) x;
  if tg_op <> 'INSERT' then
    perform rollup_local_day_forget(v_rows);
  end if;
  return null;
end $$;

drop trigger if exists rollup_hour_day_ins on rollup_hour;
drop trigger if exists rollup_hour_day_upd on rollup_hour;
drop trigger if exists rollup_hour_day_del on rollup_hour;
create trigger rollup_hour_day_ins after insert on rollup_hour referencing new table as new_rows
  for each statement execute function rollup_hour_mark_day();
create trigger rollup_hour_day_upd after update on rollup_hour referencing new table as new_rows
  for each statement execute function rollup_hour_mark_day();
create trigger rollup_hour_day_del after delete on rollup_hour referencing old table as old_rows
  for each statement execute function rollup_hour_mark_day();

alter table rollup_local_day enable row level security;
alter table rollup_local_day_state enable row level security;
alter table rollup_local_day_dirty enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') and exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on rollup_local_day, rollup_local_day_state, rollup_local_day_dirty from anon, authenticated;
  end if;
  revoke all on function rollup_local_day_forget(jsonb), rollup_hour_mark_day() from public;
end $$;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on rollup_local_day, rollup_local_day_state, rollup_local_day_dirty from cvl_dashboard;
    grant select on rollup_local_day, rollup_local_day_state, rollup_local_day_dirty to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on rollup_local_day, rollup_local_day_state, rollup_local_day_dirty from cvl_cron;
    grant select, insert, delete on rollup_local_day to cvl_cron;
    grant select, insert, update on rollup_local_day_state to cvl_cron;
    grant select, delete on rollup_local_day_dirty to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on rollup_local_day, rollup_local_day_state, rollup_local_day_dirty from cvl_eraser;
    grant select (workspace_id), delete on rollup_local_day, rollup_local_day_state, rollup_local_day_dirty to cvl_eraser;
  end if;
end $$;
