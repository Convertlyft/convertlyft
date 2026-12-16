alter table seo_audit_runs add column if not exists google_facts jsonb;
alter table seo_audit_runs add column if not exists google_facts_at timestamptz;

create index if not exists idx_seo_audit_runs_google_pending
  on seo_audit_runs (finished_at)
  where provider = 'spider' and status = 'done' and google_facts_at is null;

create table if not exists gsc_url_inspections (
  id            bigint generated always as identity primary key,
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  site_url      text not null,
  gsc_day       date not null,
  task_id       text not null,
  url           text not null,
  calls         integer not null,
  outcome       text not null,
  inspected_at  timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'gsc_url_inspections_calls_check') then
    alter table gsc_url_inspections add constraint gsc_url_inspections_calls_check check (calls >= 1);
  end if;
end $$;

create index if not exists idx_gsc_url_inspections_quota on gsc_url_inspections (site_url, gsc_day);

alter table gsc_url_inspections enable row level security;
do $$
begin
  revoke all on gsc_url_inspections from anon, authenticated;
exception when undefined_object then
  null;
end $$;

comment on table gsc_url_inspections is
  'URL Inspection calls spent per Search Console property per GSC day (Google allows 2,000 per site per day). Internal only.';
comment on column seo_audit_runs.google_facts is
  'S20: the Google facts assessed for this run, kept so a failed post is retried without a second Inspection slice.';
comment on column seo_audit_runs.google_facts_at is
  'S20: when the spider accepted this run''s Google facts. Null: not yet assessed or not yet delivered.';
