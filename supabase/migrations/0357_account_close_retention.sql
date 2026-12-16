
alter table public.billing_accounts add column if not exists closed_at timestamptz;
alter table public.billing_accounts add column if not exists purge_after timestamptz;
alter table public.billing_accounts add column if not exists delete_requested_at timestamptz;
create index if not exists billing_accounts_purge_after_idx on public.billing_accounts (purge_after) where purge_after is not null;

comment on column public.billing_accounts.closed_at is
  'When the owner closed the account in Settings (0357). Null = open; an open account is never erased by account-retention.';
comment on column public.billing_accounts.purge_after is
  'The deletion date shown to the owner (0357): closed_at + 12 months, or delete_requested_at + 72 hours. Erasing also needs cvl_account_erase_due. Cleared once erased.';
comment on column public.billing_accounts.delete_requested_at is
  'When the owner pressed "Delete everything" in Settings (0357). Cancellable for 72 hours.';

alter table public.workspaces drop constraint if exists workspaces_ingest_disabled_source_check;
alter table public.workspaces add constraint workspaces_ingest_disabled_source_check
  check (ingest_disabled_source is null or ingest_disabled_source in ('admin', 'lock', 'closed'));

create or replace function public.cvl_account_erase_due(
  p_closed timestamptz, p_purge timestamptz, p_delete_requested timestamptz, p_now timestamptz)
returns boolean language sql immutable set search_path = '' as $$
  select p_closed is not null and p_purge is not null and p_purge <= p_now
     and ((p_delete_requested is not null and p_delete_requested + interval '72 hours' <= p_now)
          or p_closed + interval '12 months' <= p_now);
$$;

create or replace function public.cvl_accounts_due_for_erase()
returns table (id uuid, closed_at timestamptz, purge_after timestamptz, delete_requested_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.id, a.closed_at, a.purge_after, a.delete_requested_at
    from public.billing_accounts a
   where a.purge_after is not null
     and public.cvl_account_erase_due(a.closed_at, a.purge_after, a.delete_requested_at, now())
   order by a.purge_after, a.id;
$$;

create or replace function public.cvl_account_purge_done(p_account uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.billing_accounts a set purge_after = null
   where a.id = p_account and a.purge_after is not null
     and not exists (select 1 from public.workspaces w where w.billing_account_id = p_account);
  if not found then
    return false;
  end if;
  insert into public.admin_audit (actor_id, actor_email, action, target_type, target_id, after, reason)
  select u.user_id, u.email, 'account.purge_done', 'billing_account', p_account::text,
         jsonb_build_object('purge_after', null), 'account-retention: erased through runGdpr (pricing v2 V8)'
    from public.admin_users u where u.user_id = '50bddba6-e05f-4d83-8982-c52f6e20d1bf' and u.is_system;
  if not found then
    raise exception 'cvl_account_purge_done: the system actor (0307) is missing' using errcode = '55000';
  end if;
  return true;
end;
$$;

create or replace function public.cvl_account_close(p_account uuid, p_actor uuid, p_mode text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v_before jsonb;
  v_closed timestamptz;
  v_purge timestamptz;
begin
  if p_mode is null or p_mode not in ('close', 'delete_now') then
    raise exception 'cvl_account_close: mode must be close or delete_now' using errcode = '22023';
  end if;
  select jsonb_build_object('closed_at', a.closed_at, 'purge_after', a.purge_after, 'delete_requested_at', a.delete_requested_at)
    into v_before
    from public.billing_accounts a where a.id = p_account and a.owner_user_id = p_actor
     for update;
  if v_before is null then
    raise exception 'cvl_account_close: % is not an account % owns', p_account, p_actor using errcode = '42501';
  end if;

  if p_mode = 'close' then
    update public.billing_accounts
       set closed_at = coalesce(closed_at, now()),
           purge_after = coalesce(purge_after, coalesce(closed_at, now()) + interval '12 months')
     where id = p_account
     returning closed_at, purge_after into v_closed, v_purge;
  else
    update public.billing_accounts
       set closed_at = coalesce(closed_at, now()),
           delete_requested_at = coalesce(delete_requested_at, now()),
           purge_after = least(coalesce(purge_after, 'infinity'::timestamptz), coalesce(delete_requested_at, now()) + interval '72 hours')
     where id = p_account
     returning closed_at, purge_after into v_closed, v_purge;
  end if;

  update public.workspaces
     set ingest_disabled_at = v_closed, ingest_disabled_source = 'closed'
   where billing_account_id = p_account and ingest_disabled_at is null;

  insert into public.admin_audit (actor_id, action, target_type, target_id, on_behalf_of, before, after, reason)
  values (p_actor, case p_mode when 'close' then 'account.close' else 'account.delete_requested' end,
          'billing_account', p_account::text, p_actor, v_before,
          jsonb_build_object('closed_at', v_closed, 'purge_after', v_purge, 'mode', p_mode),
          'the owner, in Settings (pricing v2 V8)');
  return v_purge;
end;
$$;

create or replace function public.cvl_account_reopen(p_account uuid, p_actor uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_before jsonb;
  v_requested timestamptz;
begin
  select jsonb_build_object('closed_at', a.closed_at, 'purge_after', a.purge_after, 'delete_requested_at', a.delete_requested_at),
         a.delete_requested_at
    into v_before, v_requested
    from public.billing_accounts a where a.id = p_account and a.owner_user_id = p_actor and a.closed_at is not null
     for update;
  if v_before is null or (v_requested is not null and v_requested + interval '72 hours' <= now()) then
    return false;
  end if;
  update public.billing_accounts set closed_at = null, purge_after = null, delete_requested_at = null where id = p_account;
  update public.workspaces
     set ingest_disabled_at = null, ingest_disabled_source = null
   where billing_account_id = p_account and ingest_disabled_source = 'closed';
  insert into public.admin_audit (actor_id, action, target_type, target_id, on_behalf_of, before, after, reason)
  values (p_actor, case when v_requested is null then 'account.reopen' else 'account.deletion_cancelled' end,
          'billing_account', p_account::text, p_actor, v_before,
          jsonb_build_object('closed_at', null, 'purge_after', null, 'delete_requested_at', null),
          'the owner, in Settings (pricing v2 V8)');
  return true;
end;
$$;

create or replace function public.cvl_account_deleting(p_workspace uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select a.delete_requested_at is not null
                     from public.workspaces w join public.billing_accounts a on a.id = w.billing_account_id
                    where w.id = p_workspace), false);
$$;

create or replace function public.cvl_user_has_second_factor(p_user uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_has boolean := false;
begin
  if to_regclass('auth.mfa_factors') is null then
    return false;
  end if;
  execute 'select exists (select 1 from auth.mfa_factors f where f.user_id = $1 and f.status::text = ''verified'')'
     into v_has using p_user;
  return coalesce(v_has, false);
end;
$$;

revoke all on function public.cvl_accounts_due_for_erase() from public;
revoke all on function public.cvl_account_purge_done(uuid) from public;
revoke all on function public.cvl_account_close(uuid, uuid, text) from public;
revoke all on function public.cvl_account_reopen(uuid, uuid) from public;
revoke all on function public.cvl_user_has_second_factor(uuid) from public;
revoke all on function public.cvl_account_deleting(uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.cvl_accounts_due_for_erase() from anon, authenticated;
    revoke all on function public.cvl_account_purge_done(uuid) from anon, authenticated;
    revoke all on function public.cvl_account_close(uuid, uuid, text) from anon, authenticated;
    revoke all on function public.cvl_account_reopen(uuid, uuid) from anon, authenticated;
    revoke all on function public.cvl_user_has_second_factor(uuid) from anon, authenticated;
    revoke all on function public.cvl_account_deleting(uuid) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function public.cvl_accounts_due_for_erase() from service_role;
    revoke all on function public.cvl_account_purge_done(uuid) from service_role;
    revoke all on function public.cvl_account_close(uuid, uuid, text) from service_role;
    revoke all on function public.cvl_account_reopen(uuid, uuid) from service_role;
    revoke all on function public.cvl_user_has_second_factor(uuid) from service_role;
    revoke all on function public.cvl_account_deleting(uuid) from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant execute on function public.cvl_account_close(uuid, uuid, text) to cvl_dashboard;
    grant execute on function public.cvl_account_reopen(uuid, uuid) to cvl_dashboard;
    grant execute on function public.cvl_user_has_second_factor(uuid) to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant execute on function public.cvl_accounts_due_for_erase() to cvl_cron;
    grant execute on function public.cvl_account_purge_done(uuid) to cvl_cron;
    grant execute on function public.cvl_account_deleting(uuid) to cvl_cron;
  end if;
end $$;
