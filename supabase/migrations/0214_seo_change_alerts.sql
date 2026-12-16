alter table seo_audit_runs add column if not exists changes jsonb;

create table if not exists seo_change_alerts (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  run_id        uuid not null,
  base_run_id   uuid not null,
  url           text not null,
  issue_id      text not null,
  change        text not null,
  created_at    timestamptz not null default now(),
  unique (run_id, url, issue_id),
  constraint seo_change_alerts_run_fk foreign key (run_id, workspace_id)
    references seo_audit_runs (id, workspace_id) on delete cascade,
  constraint seo_change_alerts_base_fk foreign key (base_run_id, workspace_id)
    references seo_audit_runs (id, workspace_id) on delete cascade
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_change_alerts_change_check') then
    alter table seo_change_alerts add constraint seo_change_alerts_change_check
      check (change in ('detected', 'detected_again', 'no_longer_detected'));
  end if;
end $$;

create index if not exists idx_seo_change_alerts_key
  on seo_change_alerts (workspace_id, issue_id, url, created_at desc);
create index if not exists idx_seo_change_alerts_base
  on seo_change_alerts (base_run_id, workspace_id);
create index if not exists idx_seo_audit_runs_changes_pending
  on seo_audit_runs (finished_at) where changes is null and status = 'done';

alter table seo_change_alerts enable row level security;
do $$
begin
  revoke all on seo_change_alerts from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select, insert on table public.seo_change_alerts to cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.seo_change_alerts to cvl_dashboard;
  end if;
end $$;

comment on table seo_change_alerts is
  'SEO change alerts (SEO-1 S27): a finding key detected, detected again or no longer detected on a full crawl, against the previous full crawl of the same site. Words are composed at read time.';
comment on column seo_audit_runs.changes is
  'S27: this crawl compared with the previous full crawl of the site. NULL = not evaluated (or never alerts); state no-baseline | not-compared | compared.';
