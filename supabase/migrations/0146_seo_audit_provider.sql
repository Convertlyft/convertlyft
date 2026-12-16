alter table seo_audit_runs
  add column if not exists provider text not null default 'dataforseo';

alter table seo_audit_runs
  add column if not exists source text not null default 'app';

alter table seo_audit_runs
  add column if not exists counts_against_quota boolean not null default true;

alter table seo_audit_runs
  add column if not exists claimed_scan_id text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_audit_runs_provider_check') then
    alter table seo_audit_runs add constraint seo_audit_runs_provider_check
      check (provider in ('dataforseo', 'spider'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_audit_runs_source_check') then
    alter table seo_audit_runs add constraint seo_audit_runs_source_check
      check (source in ('app', 'free-scan'));
  end if;
end $$;

create unique index if not exists idx_seo_audit_runs_claimed_scan
  on seo_audit_runs (workspace_id, claimed_scan_id)
  where claimed_scan_id is not null;
