create table if not exists account_usage_month (
  account_id   uuid not null references billing_accounts (id) on delete cascade,
  month        date not null check (extract(day from month) = 1),
  visits       integer not null default 0 check (visits >= 0),
  pages        integer not null default 0 check (pages >= 0),
  replays      integer not null default 0 check (replays >= 0),
  computed_at  timestamptz not null default now(),
  primary key (account_id, month)
);
comment on table account_usage_month is
  'The three meters per billing account per UTC month (0267): visits, crawled pages, replays. '
  'A daily snapshot replaced by refreshAccountUsage, read by the usage panel, the tracker config and the replay door.';

alter table account_usage_month enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table account_usage_month from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on table account_usage_month from cvl_local_ro;
    grant select, insert, update on table account_usage_month to cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table account_usage_month to cvl_dashboard;
  end if;
end $$;
