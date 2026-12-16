create table if not exists share_links (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references workspaces(id) on delete cascade,

  token           text not null unique
    check (length(token) = 12 and token ~ '^[A-Za-z0-9]+$'),

  content_kind    text not null
    check (content_kind in (
      'seo-report', 'article', 'conversion-report', 'paid-report',
      'site-audit', 'insight-card', 'funnel-report'
    )),

  content_id      uuid not null,

  access_mode     text not null default 'workspace'
    check (access_mode in ('workspace', 'invited')),

  created_by      uuid not null references auth.users(id) on delete cascade,

  label           text,

  snapshot        jsonb,

  revoked         boolean not null default false,
  created_at      timestamptz not null default now(),

  last_opened_at  timestamptz,

  view_count      integer not null default 0
);

comment on column share_links.snapshot is
  'Frozen content snapshot. NULL = live (articles). A value = the report as it was when the link was generated — re-opening shows the same numbers.';

create index if not exists idx_share_links_ws_created
  on share_links (workspace_id, created_at desc);

create index if not exists idx_share_links_token
  on share_links (token);

create table if not exists share_invites (
  id              uuid primary key default gen_random_uuid(),
  link_id         uuid not null references share_links(id) on delete cascade,

  email           text not null
    check (email ~* '^[^@]+@[^@]+\.[^@]+$'),

  invited_by      uuid not null references auth.users(id) on delete cascade,
  status          text not null default 'pending'
    check (status in ('pending', 'opened', 'revoked')),
  invited_at      timestamptz not null default now(),
  first_opened_at timestamptz,

  unique(link_id, email)
);

create index if not exists idx_share_invites_link
  on share_invites (link_id, status);

alter table share_links   enable row level security;
alter table share_invites enable row level security;

do $$
begin
  revoke all on share_links, share_invites from anon, authenticated;
exception when undefined_object then
  null;
end $$;