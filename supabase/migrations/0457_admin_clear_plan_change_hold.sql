set lock_timeout = '3s';

create or replace function admin_private.clear_plan_change_hold(p_account uuid, p_at_ms bigint)
returns table (was_to text, was_at timestamptz, was_held_since timestamptz)
language sql volatile security definer set search_path = ''
as $$
  with prev as (
    select a.id, a.plan_change_to, a.plan_change_at, a.plan_change_held_since
      from public.billing_accounts a
     where a.id = p_account
       and a.plan_change_held_since is not null
       and (extract(epoch from a.plan_change_at) * 1000)::bigint = p_at_ms
       and a.plan_change_at < now() - make_interval(mins => 5)
       for update)
  update public.billing_accounts b
     set plan_change_at = null, plan_change_to = null, plan_change_move = null, plan_change_held_since = null
    from prev
   where b.id = prev.id
  returning prev.plan_change_to, prev.plan_change_at, prev.plan_change_held_since
$$;
revoke all on function admin_private.clear_plan_change_hold(uuid, bigint) from public;

do $g$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function admin_private.clear_plan_change_hold(uuid, bigint) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function admin_private.clear_plan_change_hold(uuid, bigint) from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select (plan_change_to, plan_change_held_since, pending_plan, pending_plan_visits) on table public.billing_accounts to cvl_admin;
    grant execute on function admin_private.clear_plan_change_hold(uuid, bigint) to cvl_admin;
  end if;
end $g$;
