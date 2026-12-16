create table if not exists lifecycle_email_log (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  user_id      uuid not null,
  kind         text not null check (kind in (
                 'tag_sending', 'nothing_arrived', 'credits_low', 'credits_spent',
                 'plan_started', 'plan_changed', 'plan_cancelled', 'payment_failed')),
  key          text not null default '' check (length(key) <= 255),
  claimed_at   timestamptz not null default now(),
  outcome      text check (outcome in ('sent', 'failed')),
  provider_id  text,
  error        text check (length(error) <= 500),
  primary key (workspace_id, user_id, kind, key)
);

alter table lifecycle_email_log enable row level security;

create or replace function workspace_owner_emails(p_workspace_id uuid)
returns table (user_id uuid, email text)
language sql
security definer
set search_path = public, pg_temp
as $$
  select m.user_id, u.email
  from workspace_members m
  join auth.users u on u.id = m.user_id
  where m.workspace_id = p_workspace_id
    and m.role = 'owner'
    and u.email is not null and u.email <> ''
  order by u.email asc;
$$;

revoke all on function workspace_owner_emails(uuid) from public;

alter table stripe_events drop constraint if exists stripe_events_applied_check;
alter table stripe_events add constraint stripe_events_applied_check
  check (applied in ('plan', 'topup', 'cancel', 'payment_failed'));

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select, insert, update on table lifecycle_email_log to cvl_local_ro;
    grant execute on function workspace_owner_emails(uuid) to cvl_local_ro;
    grant select (event_id, event_type, workspace_id, applied, received_at) on table stripe_events to cvl_local_ro;
    grant select (billing_account_id, entry_type, amount, period) on table credit_ledger to cvl_local_ro;
    grant select (id, plan, plan_interval) on table billing_accounts to cvl_local_ro;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table lifecycle_email_log from public, anon, authenticated;
    revoke all on function workspace_owner_emails(uuid) from anon, authenticated;
  end if;
end $$;
