create table if not exists metering_coverage (
  id                   bigint generated always as identity primary key,
  vendor               text not null check (vendor in ('openrouter', 'dataforseo', 'typesafe')),
  window_start         timestamptz not null,
  window_end           timestamptz not null,
  day                  date not null,
  vendor_counter       numeric(14, 6),
  vendor_reported_usd  numeric(12, 6),
  recorded_usd         numeric(12, 6) not null,
  estimated_usd        numeric(12, 6) not null,
  calls                integer not null,
  unpriced_calls       integer not null,
  unpriced_by_feature  jsonb not null default '[]'::jsonb,
  coverage_pct         numeric(6, 2),
  unmetered_usd        numeric(12, 6),
  alerted              boolean not null default false,
  computed_at          timestamptz not null default now(),
  constraint metering_coverage_window_chk check (window_end > window_start),
  constraint metering_coverage_one_reading_uq unique (vendor, window_end)
);
comment on table metering_coverage is
  'One row per vendor per reconciliation run (0266): what the vendor billed over the window versus '
  'what vendor_calls recorded. The daily job writes it; the admin metering-health page reads it.';

create index if not exists metering_coverage_vendor_day_idx on metering_coverage (vendor, day desc);

alter table metering_coverage enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table metering_coverage from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on table metering_coverage from cvl_local_ro;
    grant select, insert on table metering_coverage to cvl_local_ro;
  end if;
end $$;
