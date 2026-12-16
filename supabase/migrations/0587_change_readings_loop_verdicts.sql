set local lock_timeout = '3s';
set local statement_timeout = '30s';

create table if not exists change_readings (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references workspaces (id) on delete cascade,
  todo_id             uuid references todos (id) on delete cascade,
  change_marker_id    uuid references change_markers (id) on delete cascade,
  marked_at           timestamptz not null,
  metric              text check (metric is null or (metric <> '' and length(metric) <= 400)),
  direction           text check (direction in ('up', 'down')),
  word                text not null default 'too_early' check (word in ('better', 'worse', 'too_early', 'not_judged')),
  reason              text,
  days                int not null default 7 check (days in (7, 14, 21, 28)),
  days_after_complete int not null default 0,
  may_move            int not null default 0 check (may_move >= 0),
  before_n            numeric,
  before_d            numeric,
  after_n             numeric,
  after_d             numeric,
  says                text not null,
  final               boolean not null default false,
  read_at             timestamptz,
  created_at          timestamptz not null default now(),
  check ((todo_id is null) <> (change_marker_id is null)),
  check ((metric is null) = (direction is null)),
  check (days_after_complete between 0 and days),
  check (not final or word <> 'too_early')
);
create unique index if not exists change_readings_claim on change_readings (todo_id, marked_at);
create unique index if not exists change_readings_change on change_readings (change_marker_id);
create index if not exists change_readings_open on change_readings (workspace_id) where not final;
alter table change_readings enable row level security;

create table if not exists loop_verdicts (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  reading_id   uuid not null unique references change_readings (id) on delete cascade,
  metric       text not null,
  word         text not null check (word in ('better', 'worse', 'no_clear_change', 'not_judged')),
  reason       text,
  days         int not null check (days in (7, 14, 21, 28)),
  before_n     numeric,
  before_d     numeric,
  after_n      numeric,
  after_d      numeric,
  says         text not null,
  decided_at   timestamptz not null default now()
);
create index if not exists loop_verdicts_newest on loop_verdicts (workspace_id, decided_at desc);
alter table loop_verdicts enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table change_readings, loop_verdicts from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, update on table public.change_readings to cvl_cron;
    grant select, insert on table public.loop_verdicts to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.change_readings, public.loop_verdicts to cvl_eraser;
  end if;
end $$;

comment on table change_readings is
  'CVL-846 S23: one reading per fix claim or marked change, of the figure picked when it was marked; 7 complete days each side, widened to 28; the nightly change-readings job keeps it.';
comment on table loop_verdicts is
  'CVL-846 S23: the verdict ledger; one row per final reading, written once.';
