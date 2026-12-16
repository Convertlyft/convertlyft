create extension if not exists pgcrypto;

create table workspaces (
  id                     uuid primary key default gen_random_uuid(),
  name                   text not null,
  public_key             text not null unique,
  secret_key             text not null unique,
  public_key_revoked_at  timestamptz,
  secret_key_revoked_at  timestamptz,
  created_at             timestamptz not null default now()
);

create table funnels (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  name         text not null,
  created_at   timestamptz not null default now()
);

create table stages (
  id        uuid primary key default gen_random_uuid(),
  funnel_id uuid not null references funnels (id) on delete cascade,
  key       text not null,
  name      text not null,
  position  integer not null,
  unique (funnel_id, key),
  unique (funnel_id, position)
);

create table event_mappings (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  event_key    text not null,
  stage_id     uuid not null references stages (id) on delete cascade,
  primary key (workspace_id, event_key)
);

create table visitors (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  anonymous_id     text not null,
  identified_email text,
  created_at       timestamptz not null default now(),
  unique (workspace_id, anonymous_id)
);

create table events (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  funnel_id    uuid not null references funnels (id) on delete cascade,
  event_id     uuid not null,
  visitor_id   uuid not null references visitors (id) on delete cascade,
  event_key    text not null,
  stage_id     uuid references stages (id),
  occurred_at  timestamptz not null,
  received_at  timestamptz not null default now(),
  properties   jsonb not null default '{}'::jsonb,
  unique (workspace_id, event_id)
);

create index idx_events_workspace_received
  on events (workspace_id, received_at desc);

create table workspace_members (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  role         text not null default 'member',
  created_at   timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create or replace function is_workspace_member(target_workspace_id uuid)
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1
    from workspace_members m
    where m.workspace_id = target_workspace_id
      and m.user_id = auth.uid()
  );
$$;

alter table workspaces       enable row level security;
alter table funnels          enable row level security;
alter table stages           enable row level security;
alter table event_mappings   enable row level security;
alter table visitors         enable row level security;
alter table events           enable row level security;
alter table workspace_members enable row level security;

create policy "members read own workspaces"
  on workspaces for select
  using (is_workspace_member(id));

create policy "members read own funnels"
  on funnels for select
  using (is_workspace_member(workspace_id));

create policy "members read own stages"
  on stages for select
  using (exists (
    select 1 from funnels f
    where f.id = stages.funnel_id
      and is_workspace_member(f.workspace_id)
  ));

create policy "members read own event mappings"
  on event_mappings for select
  using (is_workspace_member(workspace_id));

create policy "members read own visitors"
  on visitors for select
  using (is_workspace_member(workspace_id));

create policy "members read own events"
  on events for select
  using (is_workspace_member(workspace_id));

create policy "members read own memberships"
  on workspace_members for select
  using (user_id = auth.uid());

