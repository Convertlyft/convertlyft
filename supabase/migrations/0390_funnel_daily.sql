create table if not exists funnel_daily (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  steps_key     text not null check (steps_key ~ '^[0-9a-f]{32}$'),
  day           date not null,
  counts        integer[] not null check (cardinality(counts) between 1 and 6),
  converted_end integer not null default 0,
  built_at      timestamptz not null default now(),
  primary key (workspace_id, steps_key, day)
);

alter table funnel_daily enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table funnel_daily from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select on table funnel_daily to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update, delete on table funnel_daily to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table funnel_daily to cvl_eraser;
  end if;
end $$;
