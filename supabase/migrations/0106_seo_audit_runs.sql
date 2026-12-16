create table if not exists seo_audit_runs (
  id           uuid not null primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  task_id      text,
  status       text not null default 'posted',
  summary      jsonb,
  pages        jsonb,
  cost_usd     numeric(12, 6) not null default 0,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_audit_runs_status_check') then
    alter table seo_audit_runs add constraint seo_audit_runs_status_check
      check (status in ('posted', 'done', 'failed'));
  end if;
end $$;

create index if not exists idx_seo_audit_runs_ws_started
  on seo_audit_runs (workspace_id, started_at desc);

alter table seo_audit_runs enable row level security;
