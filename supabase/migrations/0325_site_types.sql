create table if not exists site_types (
  workspace_id  uuid primary key references workspaces (id) on delete cascade,
  status        text not null check (status in ('confirmed', 'estimated', 'needs_you')),
  type          text check (type in ('shop', 'service', 'lead_gen', 'saas', 'content')),
  candidates    text[] check (candidates is null or (cardinality(candidates) = 2
                  and candidates <@ array['shop', 'service', 'lead_gen', 'saas', 'content'])),
  reason        text,
  mix           jsonb,
  asked_mix     jsonb,
  asked_type    text,
  set_by        text not null default 'system' check (set_by in ('you', 'teammate', 'app', 'system')),
  set_by_user   uuid,
  set_by_token  uuid,
  set_by_label  text,
  previous      jsonb,
  previous_set_by_user uuid,
  confirmed_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check ((status in ('confirmed', 'estimated') and type is not null) or (status = 'needs_you' and type is null)),
  check ((status = 'needs_you') = (candidates is not null))
);

alter table site_types enable row level security;

do $$
begin
  revoke all on site_types from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    revoke all on site_types from cvl_dashboard;
    grant select, insert, update on site_types to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on site_types from cvl_cron;
    grant select, insert, update on site_types to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on site_types from cvl_eraser;
    grant select (previous_set_by_user, set_by_user, workspace_id), update (previous_set_by_user, set_by_user), delete on site_types to cvl_eraser;
  end if;
end $$;
