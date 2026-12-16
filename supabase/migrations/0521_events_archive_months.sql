set local lock_timeout = '5s';

create table if not exists public.events_archive_months (
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  month           date not null check (extract(day from month) = 1),
  state           text not null check (state in ('exported', 'verified', 'dropped')),
  rows            bigint not null check (rows >= 0),
  manifest_path   text,
  manifest_sha256 text,
  exported_at     timestamptz not null,
  verified_at     timestamptz,
  dropped_at      timestamptz,
  primary key (workspace_id, month),
  check (state = 'exported' or verified_at is not null),
  check (state <> 'dropped' or dropped_at is not null),
  check ((rows = 0) = (manifest_path is null))
);
create index if not exists events_archive_months_month on public.events_archive_months (month, state);
comment on table public.events_archive_months is
  'Per site-month: in the cold events archive, verified against Postgres, or the only copy (0521, CVL-582 S17b).';
alter table public.events_archive_months enable row level security;

do $$
begin
  revoke all on table public.events_archive_months from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.events_archive_months from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.events_archive_months to cvl_eraser;
  end if;
end $$;
