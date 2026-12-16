create table if not exists rum_room_speed (
  day date not null,
  room text not null check (room ~ '^[a-z][a-z-]{0,23}$'),
  kind text not null check (kind in ('warm', 'warm-fetch', 'cold-hint', 'cold-nohint')),
  bucket smallint not null check (bucket between 0 and 15),
  n integer not null default 0 check (n >= 0),
  primary key (day, room, kind, bucket)
);

comment on table rum_room_speed is
  'L1: real-user room timings as a daily histogram (no person, workspace, URL or figure). staging/api/rum.mjs writes, staging/api/admin/speed.mjs reads.';

alter table rum_room_speed enable row level security;

do $$
begin
  revoke all on rum_room_speed from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on rum_room_speed from cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on rum_room_speed from cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    revoke all on rum_room_speed from cvl_admin;
    grant select on rum_room_speed to cvl_admin;
  end if;
end $$;

