create table if not exists telegram_link_codes (
  code         text primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  used_at      timestamptz
);

create table if not exists telegram_links (
  chat_id        bigint primary key,
  workspace_id   uuid not null references workspaces(id) on delete cascade,
  linked_at      timestamptz not null default now(),
  last_update_id bigint
);

create index if not exists idx_telegram_links_ws on telegram_links (workspace_id);

alter table telegram_link_codes enable row level security;
alter table telegram_links enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on telegram_link_codes from anon, authenticated;
    revoke all on telegram_links from anon, authenticated;
  end if;
end $$;
