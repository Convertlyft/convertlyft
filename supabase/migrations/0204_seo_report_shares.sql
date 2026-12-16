do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_audit_runs_id_workspace_key') then
    alter table seo_audit_runs add constraint seo_audit_runs_id_workspace_key unique (id, workspace_id);
  end if;
end $$;

create table if not exists seo_report_shares (
  id            uuid primary key default gen_random_uuid(),
  token         text not null unique,
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  run_id        uuid not null,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  revoked_at    timestamptz,
  includes_click_weighted_score boolean not null default false,
  constraint seo_report_shares_run_fk foreign key (run_id, workspace_id)
    references seo_audit_runs (id, workspace_id) on delete cascade
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_report_shares_token_check') then
    alter table seo_report_shares add constraint seo_report_shares_token_check
      check (token ~ '^[A-Za-z0-9]{24}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_report_shares_expiry_check') then
    alter table seo_report_shares add constraint seo_report_shares_expiry_check
      check (expires_at > created_at);
  end if;
end $$;

create index if not exists idx_seo_report_shares_ws_run
  on seo_report_shares (workspace_id, run_id) where revoked_at is null;
create index if not exists idx_seo_report_shares_run
  on seo_report_shares (run_id, workspace_id);

alter table seo_report_shares enable row level security;
do $$
begin
  revoke all on seo_report_shares from anon, authenticated;
exception when undefined_object then
  null;
end $$;
