do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    create role cvl_admin login bypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'cvl_admin_redactor') then
    create role cvl_admin_redactor nologin;
  end if;
end $$;

alter role cvl_admin with login bypassrls;
alter role cvl_admin set statement_timeout = '8s';
alter role cvl_admin set idle_in_transaction_session_timeout = '60s';
grant usage on schema public to cvl_admin, cvl_admin_redactor;

create table if not exists admin_users (
  user_id     uuid primary key,
  email       text not null,
  role        text not null check (role in ('super_admin', 'admin', 'support', 'viewer')),
  created_at  timestamptz not null default now(),
  created_by  uuid,
  revoked_at  timestamptz,
  revoked_by  uuid
);
alter table admin_users enable row level security;

create table if not exists admin_sessions (
  id                   uuid primary key default gen_random_uuid(),
  token_hash           text not null unique,
  csrf_hash            text not null,
  actor_id             uuid not null references admin_users (user_id),
  aal                  text not null check (aal in ('aal1', 'aal2')),
  provider             text not null check (provider = 'google'),
  gotrue_sealed        text not null,
  ip                   text,
  user_agent           text check (length(user_agent) <= 512),
  created_at           timestamptz not null default now(),
  last_seen_at         timestamptz not null default now(),
  step_up_at           timestamptz,
  absolute_expires_at  timestamptz not null,
  idle_timeout         interval not null,
  revoked_at           timestamptz,
  revoked_reason       text check (length(revoked_reason) <= 200)
);
create index if not exists admin_sessions_actor_open on admin_sessions (actor_id) where revoked_at is null;
alter table admin_sessions enable row level security;

create table if not exists admin_pending_actions (
  nonce_hash  text primary key,
  session_id  uuid not null references admin_sessions (id),
  actor_id    uuid not null,
  action      text not null check (length(action) <= 100),
  payload     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);
alter table admin_pending_actions enable row level security;

create table if not exists admin_audit (
  id            uuid primary key default gen_random_uuid(),
  at            timestamptz not null default now(),
  actor_id      uuid,
  actor_email   text,
  action        text not null check (length(action) <= 100),
  target_type   text check (length(target_type) <= 50),
  target_id     text check (length(target_id) <= 200),
  on_behalf_of  uuid,
  before        jsonb,
  after         jsonb,
  reason        text check (length(reason) <= 1000),
  outcome       text not null default 'ok' check (outcome in ('ok', 'refused', 'intent', 'failed')),
  related_id    uuid,
  ip            text,
  user_agent    text check (length(user_agent) <= 512),
  redacted_at   timestamptz,
  redacted_by   uuid
);
create index if not exists admin_audit_at on admin_audit (at desc);
alter table admin_audit enable row level security;

create or replace function admin_audit_guard() returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'TRUNCATE' then
    raise exception 'admin_audit is kept forever: TRUNCATE refused';
  end if;
  if current_user <> 'cvl_admin_redactor' then
    raise exception 'admin_audit is append-only: % refused for %', tg_op, current_user;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'admin_audit rows are redacted, never deleted';
  end if;
  if (new.id, new.at, new.actor_id, new.action, new.target_type, new.target_id, new.on_behalf_of,
      new.before, new.after, new.reason, new.outcome, new.related_id)
     is distinct from
     (old.id, old.at, old.actor_id, old.action, old.target_type, old.target_id, old.on_behalf_of,
      old.before, old.after, old.reason, old.outcome, old.related_id)
     or new.actor_email is not null or new.ip is not null or new.user_agent is not null
     or new.redacted_at is null then
    raise exception 'admin_audit redaction may only null actor_email, ip and user_agent';
  end if;
  return new;
end $$;

drop trigger if exists admin_audit_append_only on admin_audit;
create trigger admin_audit_append_only before update or delete on admin_audit
  for each row execute function admin_audit_guard();
drop trigger if exists admin_audit_no_truncate on admin_audit;
create trigger admin_audit_no_truncate before truncate on admin_audit
  for each statement execute function admin_audit_guard();

create table if not exists admin_refusals (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  reason    text not null check (length(reason) <= 100),
  path      text check (length(path) <= 200),
  ip        text,
  actor_id  uuid
);
create index if not exists admin_refusals_at on admin_refusals (at);
alter table admin_refusals enable row level security;

create table if not exists admin_rate_limits (
  bucket        text not null check (length(bucket) <= 200),
  window_start  timestamptz not null,
  hits          integer not null default 0,
  primary key (bucket, window_start)
);
alter table admin_rate_limits enable row level security;

create schema if not exists admin_private;
revoke all on schema admin_private from public;

create or replace function admin_private.auth_users()
returns table (id uuid, email text, email_confirmed_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select u.id, u.email::text, u.email_confirmed_at from auth.users u
$$;
revoke all on function admin_private.auth_users() from public;

create or replace function admin_private.admin_audit_redact(p_id uuid, p_by uuid)
returns boolean
language sql
security definer
set search_path = pg_catalog, public
as $$
  update public.admin_audit
     set actor_email = null, ip = null, user_agent = null, redacted_at = now(), redacted_by = p_by
   where id = p_id and redacted_at is null
  returning true
$$;
revoke all on function admin_private.admin_audit_redact(uuid, uuid) from public;

grant usage, create on schema admin_private to cvl_admin_redactor;
drop policy if exists admin_audit_redactor on admin_audit;
create policy admin_audit_redactor on admin_audit for all to cvl_admin_redactor using (true) with check (true);
grant select (id, redacted_at), update (actor_email, ip, user_agent, redacted_at, redacted_by)
  on table admin_audit to cvl_admin_redactor;

revoke all on function admin_audit_guard() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function admin_audit_guard() from anon, authenticated';
    execute 'revoke all on function admin_private.auth_users() from anon, authenticated';
    execute 'revoke all on function admin_private.admin_audit_redact(uuid, uuid) from anon, authenticated';
    execute 'revoke all on table admin_users, admin_sessions, admin_pending_actions, admin_audit, admin_refusals, admin_rate_limits from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function admin_audit_guard() from service_role';
    execute 'revoke all on function admin_private.auth_users() from service_role';
    execute 'revoke all on function admin_private.admin_audit_redact(uuid, uuid) from service_role';
    execute 'revoke all on table admin_users, admin_sessions, admin_pending_actions, admin_audit, admin_refusals, admin_rate_limits from service_role';
  end if;
end $$;

grant usage on schema admin_private to cvl_admin;
grant execute on function admin_private.auth_users() to cvl_admin;
grant execute on function admin_private.admin_audit_redact(uuid, uuid) to cvl_admin;

grant select, insert on table admin_users to cvl_admin;
grant update (role, revoked_at, revoked_by) on table admin_users to cvl_admin;
grant select, insert on table admin_sessions to cvl_admin;
grant update (aal, gotrue_sealed, last_seen_at, step_up_at, revoked_at, revoked_reason) on table admin_sessions to cvl_admin;
grant select, insert on table admin_pending_actions to cvl_admin;
grant update (used_at) on table admin_pending_actions to cvl_admin;
grant select, insert on table admin_audit to cvl_admin;
grant select, insert on table admin_refusals to cvl_admin;
grant select, insert, update, delete on table admin_rate_limits to cvl_admin;
grant select (id) on table workspaces to cvl_admin;
grant select (id) on table billing_accounts to cvl_admin;

do $$
begin
  if not pg_has_role(current_user, 'cvl_admin_redactor', 'SET') then
    execute format('grant cvl_admin_redactor to %I with set true, inherit false', current_user);
    execute 'alter function admin_private.admin_audit_redact(uuid, uuid) owner to cvl_admin_redactor';
    execute format('revoke cvl_admin_redactor from %I', current_user);
  else
    execute 'alter function admin_private.admin_audit_redact(uuid, uuid) owner to cvl_admin_redactor';
  end if;
end $$;
revoke create on schema admin_private from cvl_admin_redactor;
