set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table ask_turns add column if not exists member_id uuid references auth.users (id) on delete set null;

comment on column ask_turns.member_id is
  'CVL-648: the member who asked (runner turns). Each step''s credential is minted for this member only, through ask_mint_step_credential. NULL = no runner credential.';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (member_id), update (member_id) on ask_turns to cvl_eraser;
  end if;
end $$;

create or replace function public.ask_turn_final_stays_final() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception '0534: a finished Ask turn (%) cannot be reopened', old.run_state using errcode = 'check_violation';
end;
$$;
do $$
declare
  who text;
begin
  revoke execute on function public.ask_turn_final_stays_final() from public;
  foreach who in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = who) then
      execute format('revoke execute on function public.ask_turn_final_stays_final() from %I', who);
    end if;
  end loop;
end $$;
drop trigger if exists ask_turn_final_stays_final on ask_turns;
create trigger ask_turn_final_stays_final before update of run_state on ask_turns
  for each row when (old.run_state in ('done', 'failed', 'cancelled') and new.run_state is distinct from old.run_state)
  execute function public.ask_turn_final_stays_final();

alter table api_tokens add column if not exists ask_step_id uuid;

comment on column api_tokens.ask_step_id is
  'CVL-648: the Ask step this token was minted for. Set only by ask_mint_step_credential. Not null = a step credential: left out of the owner''s token list and routes, refused by the MCP door once its creator lacks ai_spend, deleted a day after it ends.';

create or replace function public.ask_step_authority(p_step uuid, p_lease_owner text, p_attempt integer)
returns table (workspace_id uuid, member_id uuid, seat_role text, seat_rights text[], account_suspended boolean,
               lease_until timestamptz, untrusted boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.workspace_id, t.member_id, m.role, coalesce(m.rights, '{}'::text[]),
         exists (select 1 from workspaces w join billing_accounts a on a.id = w.billing_account_id
                  where w.id = s.workspace_id and a.suspended_at is not null),
         s.lease_until, coalesce(t.untrusted, false)
    from ask_steps s
    join ask_turns t on t.id = s.turn_id and t.workspace_id = s.workspace_id
    left join workspace_members m
      on m.workspace_id = s.workspace_id and m.user_id = t.member_id and m.removed_at is null
   where s.id = p_step and s.status = 'running' and s.lease_owner = p_lease_owner and s.attempt = p_attempt
     and s.lease_until > now() and t.run_state = 'running' and t.created_at > now() - interval '3 hours'
$$;

create or replace function public.ask_mint_step_credential(p_step uuid, p_lease_owner text, p_attempt integer,
                                                           p_token_id text, p_secret_hash text, p_scopes text[])
returns table (token_row uuid, expires_at timestamptz, refused text)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  read_scopes constant text[] := array['workspaces:read', 'reports:read', 'sessions:read', 'replays:read', 'issues:read',
                                       'board:read', 'changes:read', 'proposals:read', 'memory:read'];
  max_turn_age constant interval := interval '3 hours';
  mint_cap constant integer := 36;
  v_ws uuid;
  v_turn uuid;
  v_turn_created timestamptz;
  v_member uuid;
  v_lease timestamptz;
  v_role text;
  v_rights text[];
  v_id uuid := gen_random_uuid();
  v_expires timestamptz;
begin
  if p_token_id is null or p_token_id !~ '^[0-9a-f]{12}$' or p_secret_hash is null or p_secret_hash !~ '^[0-9a-f]{64}$' then
    return query select null::uuid, null::timestamptz, 'bad_token'::text;
    return;
  end if;
  if p_scopes is null or cardinality(p_scopes) = 0 or array_position(p_scopes, null) is not null
     or not (p_scopes <@ read_scopes) then
    return query select null::uuid, null::timestamptz, 'bad_scope'::text;
    return;
  end if;
  select s.workspace_id, s.turn_id, t.created_at, t.member_id, s.lease_until into v_ws, v_turn, v_turn_created, v_member, v_lease
    from ask_steps s join ask_turns t on t.id = s.turn_id and t.workspace_id = s.workspace_id
   where s.id = p_step and s.status = 'running' and s.lease_owner = p_lease_owner and s.attempt = p_attempt
     and s.lease_until > now() and t.run_state = 'running'
     for update of s;
  if v_ws is null then
    return query select null::uuid, null::timestamptz, 'no_lease'::text;
    return;
  end if;
  if v_turn_created <= now() - max_turn_age then
    return query select null::uuid, null::timestamptz, 'turn_expired'::text;
    return;
  end if;
  if v_member is null then
    return query select null::uuid, null::timestamptz, 'no_member'::text;
    return;
  end if;
  if (select count(*) from api_tokens k where k.workspace_id = v_ws
        and k.ask_step_id in (select x.id from ask_steps x where x.turn_id = v_turn)) >= mint_cap then
    return query select null::uuid, null::timestamptz, 'mint_cap'::text;
    return;
  end if;
  select m.role, coalesce(m.rights, '{}'::text[]) into v_role, v_rights
    from workspace_members m where m.workspace_id = v_ws and m.user_id = v_member and m.removed_at is null
     for share;
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return query select null::uuid, null::timestamptz, 'seat_removed'::text;
    return;
  end if;
  if v_role <> 'owner' and not ('ai_spend' = any (v_rights)) then
    return query select null::uuid, null::timestamptz, 'right_removed'::text;
    return;
  end if;
  if exists (select 1 from workspaces w join billing_accounts a on a.id = w.billing_account_id
              where w.id = v_ws and a.suspended_at is not null) then
    return query select null::uuid, null::timestamptz, 'account_suspended'::text;
    return;
  end if;
  update api_tokens set revoked_at = now()
   where workspace_id = v_ws and ask_step_id = p_step and revoked_at is null;
  delete from api_tokens k
   where k.workspace_id = v_ws and k.ask_step_id is not null and coalesce(k.revoked_at, k.expires_at) < now() - interval '1 day';
  v_expires := least(v_lease, now() + interval '15 minutes');
  insert into api_tokens (id, workspace_id, created_by, name, token_id, secret_hash, scopes, is_demo, created_at, expires_at,
                          ask_step_id)
  values (v_id, v_ws, v_member, 'Ask step ' || p_step::text, p_token_id, p_secret_hash,
          array(select distinct x from unnest(p_scopes) x order by 1), false, now(), v_expires, p_step);
  return query select v_id, v_expires, null::text;
end;
$$;

create or replace function public.ask_revoke_step_credential(p_step uuid, p_lease_owner text, p_attempt integer)
returns integer
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_ws uuid;
  v_count integer;
begin
  select s.workspace_id into v_ws from ask_steps s
   where s.id = p_step and s.lease_owner = p_lease_owner and s.attempt = p_attempt;
  if v_ws is null then
    return 0;
  end if;
  update api_tokens set revoked_at = now()
   where workspace_id = v_ws and ask_step_id = p_step and revoked_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.ask_mark_turn_untrusted(p_step uuid, p_lease_owner text, p_attempt integer)
returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_turn uuid;
begin
  select s.turn_id into v_turn from ask_steps s join ask_turns t on t.id = s.turn_id
   where s.id = p_step and s.status = 'running' and s.lease_owner = p_lease_owner and s.attempt = p_attempt
     and s.lease_until > now() and t.run_state = 'running';
  if v_turn is null then
    return false;
  end if;
  update ask_turns set untrusted = true where id = v_turn and untrusted is distinct from true;
  return true;
end;
$$;

do $$
declare
  fn text;
  who text;
begin
  foreach fn in array array['public.ask_step_authority(uuid, text, integer)',
                            'public.ask_mint_step_credential(uuid, text, integer, text, text, text[])',
                            'public.ask_revoke_step_credential(uuid, text, integer)',
                            'public.ask_mark_turn_untrusted(uuid, text, integer)'] loop
    execute format('revoke execute on function %s from public', fn);
    foreach who in array array['anon', 'authenticated', 'service_role', 'cvl_cron', 'cvl_dashboard', 'cvl_eraser',
                               'cvl_admin'] loop
      if exists (select 1 from pg_roles where rolname = who) then
        execute format('revoke execute on function %s from %I', fn, who);
      end if;
    end loop;
    execute format('grant execute on function %s to cvl_ask_worker', fn);
  end loop;
end $$;
