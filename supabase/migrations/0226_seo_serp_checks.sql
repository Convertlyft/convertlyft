create table if not exists seo_serp_checks (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references workspaces (id) on delete cascade,
  claim_key      text not null,
  keyword        text not null,
  location_code  integer not null,
  language_code  text not null,
  device         text not null default 'desktop',
  depth          integer not null,
  run_date       date not null default current_date,
  status         text not null default 'claimed',
  task_id        text,
  target_domain  text,
  page           jsonb,
  cost_usd       numeric(12, 6) not null default 0,
  created_at     timestamptz not null default now(),
  read_at        timestamptz
);

create unique index if not exists idx_seo_serp_checks_claim
  on seo_serp_checks (claim_key);

create index if not exists idx_seo_serp_checks_lookup
  on seo_serp_checks (workspace_id, keyword, location_code, run_date desc);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_serp_checks_status_check') then
    alter table seo_serp_checks add constraint seo_serp_checks_status_check
      check (status in ('claimed', 'posted', 'read', 'failed'));
  end if;
end $$;

alter table seo_serp_checks enable row level security;
do $$
begin
  revoke all on seo_serp_checks from anon, authenticated;
exception when undefined_object then
  null;
end $$;

comment on table seo_serp_checks is
  'SEO Keyword research (wave 3): one owner-pressed result-page check of one search, from a research row. Bought once a day at most; the page is stored and re-read free.';
