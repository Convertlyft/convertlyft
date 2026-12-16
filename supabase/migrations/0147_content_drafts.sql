create table if not exists content_drafts (
  id           uuid not null primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  path         text not null,
  url          text not null,
  run_id       text,
  blocks       jsonb not null,
  dropped      jsonb not null default '[]'::jsonb,
  findings     jsonb not null default '[]'::jsonb,
  json_ld      jsonb,
  model        text,
  cost_usd     numeric(12, 6) not null default 0,
  status       text not null default 'draft',
  pr_url       text,
  created_at   timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'content_drafts_status_check') then
    alter table content_drafts add constraint content_drafts_status_check
      check (status in ('draft', 'pushed'));
  end if;
end $$;

create index if not exists idx_content_drafts_ws_created
  on content_drafts (workspace_id, created_at desc);

alter table content_drafts enable row level security;
