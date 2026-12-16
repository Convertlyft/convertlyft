create table if not exists notifications (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references workspaces (id) on delete cascade,
  recipient_id  uuid not null,
  kind          text not null check (kind in ('brief', 'crawl', 'rank', 'backlinks', 'broken_findings')),
  title         text not null check (title <> ''),
  detail        text,
  link          text,
  status        text not null default 'unread' check (status in ('unread', 'read', 'dismissed')),
  failed        boolean not null default false,
  dedupe_key    text not null check (dedupe_key <> ''),
  created_at    timestamptz not null default now(),
  read_at       timestamptz,
  deliver_claimed_at timestamptz,
  delivered_at  timestamptz,
  deliver_attempts integer not null default 0 check (deliver_attempts >= 0),
  unique (recipient_id, dedupe_key)
);
comment on table notifications is
  'The bell (0272): one item per person per finished job. Once-only on (recipient_id, dedupe_key); '
  'email/Telegram go through the workspace''s Destinations. Kept 90 days.';

create index if not exists notifications_recipient_idx on notifications (recipient_id, created_at desc);
create index if not exists notifications_outbound_idx on notifications (workspace_id, created_at) where delivered_at is null;
create index if not exists notifications_created_idx on notifications (created_at);

create table if not exists notification_prefs (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  user_id      uuid not null,
  event        text not null check (event in
                 ('brief_ready', 'crawl_done', 'rank_done', 'backlinks_done', 'broken_findings', 'job_failed')),
  channel      text not null check (channel in ('in_app', 'email', 'telegram')),
  enabled      boolean not null,
  updated_at   timestamptz not null default now(),
  primary key (workspace_id, user_id, event, channel),
  constraint notification_prefs_in_app_locked check (channel <> 'in_app' or enabled)
);
comment on table notification_prefs is
  'What to send where (0272): person x event x channel. No row = in-app only. Extends the Destinations rules.';

alter table seo_briefs add column if not exists notify_requested_by uuid[] not null default '{}';
alter table seo_briefs add column if not exists notified_at timestamptz;
alter table seo_briefs add column if not exists notify_claimed_at timestamptz;
alter table seo_briefs add column if not exists advance_claimed_at timestamptz;
alter table seo_audit_runs add column if not exists notify_requested_by uuid;
alter table seo_audit_runs add column if not exists notified_at timestamptz;
alter table seo_rank_intents add column if not exists notify_requested_by uuid;
alter table seo_rank_intents add column if not exists notified_at timestamptz;

create index if not exists seo_briefs_unsettled_idx on seo_briefs (workspace_id, updated_at)
  where status in ('queued', 'crawling') or (cardinality(notify_requested_by) > 0 and notified_at is null);
create index if not exists seo_audit_runs_unnotified_idx on seo_audit_runs (workspace_id, finished_at)
  where notified_at is null and status in ('done', 'failed');

alter table notifications enable row level security;
alter table notification_prefs enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table notifications, notification_prefs from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on table notifications, notification_prefs from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    revoke all on table notifications, notification_prefs from cvl_local_ro;
    grant select, insert, update, delete on table notifications to cvl_local_ro;
    grant select on table notification_prefs to cvl_local_ro;
    grant select, insert, update on table seo_briefs to cvl_local_ro;
    grant select on table seo_site_context to cvl_local_ro;
    grant update (acted, acted_at) on table seo_opportunities to cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table notifications, notification_prefs to cvl_dashboard;
  end if;
end $$;
