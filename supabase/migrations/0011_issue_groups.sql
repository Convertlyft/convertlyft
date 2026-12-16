create table issue_groups (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  fingerprint  text not null,
  title        text not null,
  culprit      text,
  level        text,
  first_seen   timestamptz not null,
  last_seen    timestamptz not null,
  event_count  integer not null default 0,
  resolved     boolean not null default false,
  primary key (workspace_id, fingerprint)
);

create index idx_issue_groups_ws_lastseen on issue_groups (workspace_id, last_seen desc);

alter table issue_groups enable row level security;

create policy "members read own issues"
  on issue_groups for select
  using (is_workspace_member(workspace_id));
