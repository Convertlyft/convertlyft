create table if not exists conversion_postbacks (
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  event_id      uuid not null,
  platform      text not null,
  status        text not null default 'pending',
  attempts      integer not null default 0,
  ack           text,
  last_error    text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (workspace_id, event_id, platform)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'conversion_postbacks_status_check') then
    alter table conversion_postbacks add constraint conversion_postbacks_status_check
      check (status in ('pending', 'sent', 'failed', 'withheld'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'conversion_postbacks_platform_check') then
    alter table conversion_postbacks add constraint conversion_postbacks_platform_check
      check (platform in ('google_ads', 'meta'));
  end if;
end $$;

create index if not exists idx_conversion_postbacks_ws_status
  on conversion_postbacks (workspace_id, platform, status);

alter table conversion_postbacks enable row level security;
