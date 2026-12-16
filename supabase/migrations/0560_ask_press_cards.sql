set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table ask_turns add column if not exists untrusted_at timestamptz;
comment on column ask_turns.untrusted_at is
  'CVL-770 (0560): when this turn was LAST marked untrusted (ask_mark_turn_untrusted, or a follow-up''s carry). A press must come after every mark of its conversation. untrusted = true with untrusted_at null = marked before 0560: a press fails closed.';

alter table ask_conversations add column if not exists closed_at timestamptz;
comment on column ask_conversations.closed_at is
  'CVL-770 (0560, owner Q114.1): when the conversation closed (the pane closed, or its member started a new one). Its open change cards stop being pressable. Set only through ask_close_conversation / ask_close_other_conversations.';

alter table api_tokens add column if not exists ask_press_id uuid;
comment on column api_tokens.ask_press_id is
  'CVL-770 (0560): the change card this press token was minted for (ask_mint_press_credential only). Not null = a press token: the doors run only its card''s tool with its card''s args, once (ask_press_token_check), never on REST.';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_funnels_write_press_only'
                   and conrelid = 'public.api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_funnels_write_press_only
      check (not (scopes @> array['funnels:write']::text[]) or ask_press_id is not null);
  end if;
end $$;

create table if not exists ask_presses (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references workspaces (id) on delete cascade,
  conversation_id uuid not null references ask_conversations (id) on delete cascade,
  turn_id         uuid not null references ask_turns (id) on delete cascade,
  step_no         integer not null check (step_no >= 1),
  call_no         integer not null check (call_no >= 1),
  attempt         integer not null check (attempt >= 1),
  member_id       uuid references auth.users (id) on delete set null,
  tool            text not null,
  args            jsonb check (args is null or jsonb_typeof(args) = 'object'),
  args_digest     text not null check (args_digest ~ '^[0-9a-f]{64}$'),
  writes          jsonb check (writes is null or jsonb_typeof(writes) = 'array'),
  why             text not null check (why in ('always', 'untrusted')),
  state           text not null default 'proposed' check (state in
                    ('proposed', 'pressed', 'applying', 'applied', 'refused', 'unknown', 'expired', 'cancelled')),
  proposed_at     timestamptz not null default now(),
  pressed_at      timestamptz,
  pressed_by      uuid references auth.users (id) on delete set null,
  session_ref     text check (session_ref is null or session_ref ~ '^[0-9a-f]{64}$'),
  apply_turn_id   uuid unique references ask_turns (id) on delete set null,
  apply_step_id   uuid unique references ask_steps (id) on delete set null,
  sent_at         timestamptz,
  spent_at        timestamptz,
  token_id        text,
  finished_at     timestamptz,
  result_code     text,
  unique (turn_id, args_digest)
);
create index if not exists ask_presses_conversation on ask_presses (conversation_id, state);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_ask_press_fk' and conrelid = 'public.api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_ask_press_fk foreign key (ask_press_id) references ask_presses (id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'api_tokens_press_is_step' and conrelid = 'public.api_tokens'::regclass) then
    alter table api_tokens add constraint api_tokens_press_is_step check (ask_press_id is null or ask_step_id is not null);
  end if;
end $$;
alter table ask_presses enable row level security;
comment on table ask_presses is
  'CVL-770 (0560): one Ask change card each: proposed by a step, pressed by its asker, run once by a press step. The audit row; api_audit joins it on token_id. Written only through the 0560 functions.';

create or replace function public.ask_press_moves_forward() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  final constant text[] := array['applied', 'refused', 'unknown', 'expired', 'cancelled'];
begin
  if new.id is distinct from old.id or new.workspace_id is distinct from old.workspace_id
     or new.conversation_id is distinct from old.conversation_id or new.turn_id is distinct from old.turn_id
     or new.step_no is distinct from old.step_no or new.call_no is distinct from old.call_no
     or new.attempt is distinct from old.attempt or new.tool is distinct from old.tool
     or new.args_digest is distinct from old.args_digest or new.why is distinct from old.why
     or new.proposed_at is distinct from old.proposed_at then
    raise exception '0560: a change card''s identity and what it showed never change' using errcode = 'check_violation';
  end if;
  if new.member_id is distinct from old.member_id and new.member_id is not null then
    raise exception '0560: a change card''s asker may only be erased' using errcode = 'check_violation';
  end if;
  if new.state is distinct from old.state then
    if old.state = any (final) or not (
         (old.state = 'proposed' and new.state in ('pressed', 'expired'))
      or (old.state = 'pressed' and new.state in ('applying', 'refused', 'expired', 'cancelled'))
      or (old.state = 'applying' and new.state in ('applied', 'refused', 'unknown', 'cancelled'))) then
      raise exception '0560: a change card cannot move from % to %', old.state, new.state using errcode = 'check_violation';
    end if;
    if new.state = 'pressed' then
      new.pressed_at := now();
    end if;
    if new.state = any (final) then
      new.finished_at := now();
    end if;
  elsif new.pressed_at is distinct from old.pressed_at or new.finished_at is distinct from old.finished_at then
    raise exception '0560: a change card''s times are stamped by its moves only' using errcode = 'check_violation';
  end if;
  if new.pressed_by is distinct from old.pressed_by and new.pressed_by is not null
     and not (old.state = 'proposed' and new.state = 'pressed' and old.pressed_by is null) then
    raise exception '0560: who pressed is set once, by the press, and may only be erased' using errcode = 'check_violation';
  end if;
  if (new.apply_turn_id is distinct from old.apply_turn_id or new.apply_step_id is distinct from old.apply_step_id
      or new.session_ref is distinct from old.session_ref)
     and not (old.state = 'proposed' and new.state = 'pressed') then
    raise exception '0560: the apply turn is set once, by the press' using errcode = 'check_violation';
  end if;
  if (new.sent_at is distinct from old.sent_at or new.token_id is distinct from old.token_id)
     and not (old.state = 'pressed' and new.state = 'applying') then
    raise exception '0560: the send is stamped once, by the mint' using errcode = 'check_violation';
  end if;
  if new.spent_at is distinct from old.spent_at
     and not (old.spent_at is null and old.state = 'applying' and new.state = 'applying') then
    raise exception '0560: the door''s run is stamped once, by the token check, while applying' using errcode = 'check_violation';
  end if;
  if new.result_code is distinct from old.result_code and not (new.state = any (final) and new.state is distinct from old.state) then
    raise exception '0560: a result is written with the final move only' using errcode = 'check_violation';
  end if;
  if new.args is distinct from old.args and not (new.args is null and new.state = any (final)) then
    raise exception '0560: a change card''s args never change; they are cleared on a final state' using errcode = 'check_violation';
  end if;
  if new.writes is distinct from old.writes
     and not (new.writes is null and new.state in ('refused', 'expired', 'cancelled')) then
    raise exception '0560: what a change card showed never changes; it is cleared unless applied' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
drop trigger if exists ask_press_moves_forward on ask_presses;
create trigger ask_press_moves_forward before update on ask_presses
  for each row execute function public.ask_press_moves_forward();

create or replace function public.ask_press_allowed_scopes(p_tool text) returns text[]
language sql immutable set search_path = public, pg_temp as $$
  select case p_tool
    when 'cvl_remember' then array['memory:write']::text[]
    when 'cvl_create_funnel' then array['funnels:write']::text[]
    else null end
$$;

create or replace function public.ask_press_seat_ok(p_ws uuid, p_member uuid, p_tool text) returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_role text;
  v_rights text[];
  v_need text := case p_tool when 'cvl_create_funnel' then 'experiments' else 'ai_spend' end;
begin
  select m.role, coalesce(m.rights, '{}'::text[]) into v_role, v_rights
    from workspace_members m where m.workspace_id = p_ws and m.user_id = p_member and m.removed_at is null
     for share;
  if v_role is null or v_role not in ('owner', 'admin', 'member') then
    return 'seat_removed';
  end if;
  if v_role <> 'owner' and not ('ai_spend' = any (v_rights) and v_need = any (v_rights)) then
    return 'right_removed';
  end if;
  if exists (select 1 from workspaces w join billing_accounts a on a.id = w.billing_account_id
              where w.id = p_ws and a.suspended_at is not null) then
    return 'account_suspended';
  end if;
  return null;
end;
$$;

create or replace function public.ask_record_press_card(p_step uuid, p_lease_owner text, p_attempt integer, p_call_no integer,
                                                        p_tool text, p_args jsonb, p_args_digest text, p_writes jsonb,
                                                        p_why text)
returns table (card_id uuid, refused text)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_ws uuid;
  v_turn uuid;
  v_conv uuid;
  v_member uuid;
  v_step_no integer;
  v_closed timestamptz;
  v_id uuid;
begin
  if public.ask_press_allowed_scopes(p_tool) is null then
    return query select null::uuid, 'not_pressable'::text;
    return;
  end if;
  if p_args is null or jsonb_typeof(p_args) <> 'object' or octet_length(p_args::text) > 16000
     or p_args_digest is null or p_args_digest !~ '^[0-9a-f]{64}$' or p_why is null or p_why not in ('always', 'untrusted')
     or p_call_no is null or p_call_no < 1 or p_writes is null or jsonb_typeof(p_writes) <> 'array'
     or jsonb_array_length(p_writes) = 0
     or exists (select 1 from jsonb_array_elements(p_writes) w
                 where jsonb_typeof(w) <> 'object' or jsonb_typeof(w -> 'field') is distinct from 'string'
                    or jsonb_typeof(w -> 'text') is distinct from 'string' or char_length(w ->> 'text') > 1000) then
    return query select null::uuid, 'bad_card'::text;
    return;
  end if;
  select s.workspace_id, s.turn_id, t.conversation_id, t.member_id, s.step_no, c.closed_at
    into v_ws, v_turn, v_conv, v_member, v_step_no, v_closed
    from ask_steps s join ask_turns t on t.id = s.turn_id and t.workspace_id = s.workspace_id
    join ask_conversations c on c.id = t.conversation_id
   where s.id = p_step and s.status = 'running' and s.lease_owner = p_lease_owner and s.attempt = p_attempt
     and s.lease_until > now() and t.run_state = 'running' and s.kind <> 'press';
  if v_ws is null then
    return query select null::uuid, 'no_lease'::text;
    return;
  end if;
  if v_member is null then
    return query select null::uuid, 'no_member'::text;
    return;
  end if;
  if v_closed is not null then
    return query select null::uuid, 'conversation_closed'::text;
    return;
  end if;
  if not exists (select 1 from ask_presses x where x.turn_id = v_turn and x.args_digest = p_args_digest)
     and (select count(*) from ask_presses x where x.turn_id = v_turn) >= 3 then
    return query select null::uuid, 'card_cap'::text;
    return;
  end if;
  insert into ask_presses (workspace_id, conversation_id, turn_id, step_no, call_no, attempt, member_id, tool, args,
                           args_digest, writes, why)
  values (v_ws, v_conv, v_turn, v_step_no, p_call_no, p_attempt, v_member, p_tool, p_args, p_args_digest, p_writes, p_why)
  on conflict (turn_id, args_digest) do nothing
  returning id into v_id;
  if v_id is null then
    select p.id into v_id from ask_presses p where p.turn_id = v_turn and p.args_digest = p_args_digest;
  end if;
  return query select v_id, null::text;
end;
$$;

create or replace function public.ask_press_card(p_card uuid, p_member uuid, p_digest text, p_question text,
                                                 p_session_ref text)
returns table (code text, apply_turn_id uuid)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  idle_ceiling constant interval := interval '8 hours';
  c ask_presses%rowtype;
  v_conv uuid;
  v_closed timestamptz;
  v_gap interval;
  v_page text;
  v_position integer;
  v_turn uuid;
  v_step uuid;
  v_seat text;
begin
  if p_question is null or char_length(btrim(p_question)) = 0 or char_length(p_question) > 200
     or (p_session_ref is not null and p_session_ref !~ '^[0-9a-f]{64}$') then
    return query select 'bad_request'::text, null::uuid;
    return;
  end if;
  select p.conversation_id into v_conv from ask_presses p where p.id = p_card;
  if v_conv is not null then
    select cv.closed_at into v_closed from ask_conversations cv where cv.id = v_conv for no key update;
  end if;
  select * into c from ask_presses p where p.id = p_card for update;
  if c.id is null or c.member_id is distinct from p_member then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  if c.pressed_by = p_member and c.apply_turn_id is not null and c.args_digest = p_digest then
    return query select 'replay'::text, c.apply_turn_id;
    return;
  end if;
  if c.state = 'expired' then
    return query select 'expired'::text, null::uuid;
    return;
  end if;
  if c.state <> 'proposed' then
    return query select 'not_pressable'::text, null::uuid;
    return;
  end if;
  if p_digest is distinct from c.args_digest then
    return query select 'digest_mismatch'::text, null::uuid;
    return;
  end if;
  select max(x.gap) into v_gap from (
    select y.at - lag(y.at) over (order by y.at) as gap from (
      select t.created_at as at from ask_turns t where t.conversation_id = c.conversation_id and t.created_at > c.proposed_at
      union all select c.proposed_at union all select now()) y) x;
  if v_closed is null and v_gap >= idle_ceiling then
    update ask_conversations set closed_at = now() where id = c.conversation_id and closed_at is null;
    v_closed := now();
  end if;
  if v_closed is not null then
    update ask_presses set state = 'expired', result_code = 'conversation_closed', args = null, writes = null
     where conversation_id = c.conversation_id and state = 'proposed';
    return query select 'conversation_closed'::text, null::uuid;
    return;
  end if;
  v_seat := public.ask_press_seat_ok(c.workspace_id, p_member, c.tool);
  if v_seat is not null then
    return query select v_seat, null::uuid;
    return;
  end if;
  select t.page into v_page from ask_turns t where t.id = c.turn_id;
  select coalesce(max(t.position) + 1, 0) into v_position from ask_turns t where t.conversation_id = c.conversation_id;
  insert into ask_turns (conversation_id, workspace_id, position, question, page, run_state, status, member_id)
  values (c.conversation_id, c.workspace_id, v_position, p_question, v_page, 'queued', 'streaming', p_member)
  returning id into v_turn;
  insert into ask_steps (turn_id, workspace_id, step_no, kind, priority, input)
  values (v_turn, c.workspace_id, 1, 'press', 0, jsonb_build_object('card_id', c.id))
  returning id into v_step;
  update ask_conversations set updated_at = now() where id = c.conversation_id;
  update ask_presses set state = 'pressed', pressed_by = p_member, apply_turn_id = v_turn, apply_step_id = v_step,
                         session_ref = p_session_ref
   where id = c.id;
  return query select 'ok'::text, v_turn;
end;
$$;

create or replace function public.ask_close_conversation(p_conversation uuid, p_member uuid) returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from ask_turns t where t.conversation_id = p_conversation and t.position = 0
                   and t.member_id = p_member) then
    return 'not_found';
  end if;
  update ask_conversations set closed_at = now() where id = p_conversation and closed_at is null;
  update ask_presses set state = 'expired', result_code = 'conversation_closed', args = null, writes = null
   where conversation_id = p_conversation and state = 'proposed';
  return 'closed';
end;
$$;

create or replace function public.ask_close_other_conversations(p_workspace uuid, p_member uuid, p_except uuid)
returns integer
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_count integer;
begin
  with mine as (
    select c.id from ask_conversations c
     where c.workspace_id = p_workspace and c.closed_at is null and c.id is distinct from p_except
       and exists (select 1 from ask_turns t where t.conversation_id = c.id and t.position = 0 and t.member_id = p_member)
       for no key update of c
  ), closed as (
    update ask_conversations c set closed_at = now() from mine where c.id = mine.id returning c.id
  ), expired as (
    update ask_presses p set state = 'expired', result_code = 'conversation_closed', args = null, writes = null
      from closed where p.conversation_id = closed.id and p.state = 'proposed' returning p.id
  )
  select count(*) into v_count from closed;
  return v_count;
end;
$$;

create or replace function public.ask_mint_press_credential(p_step uuid, p_lease_owner text, p_attempt integer,
                                                            p_token_id text, p_secret_hash text)
returns table (token_row uuid, expires_at timestamptz, card_id uuid, tool text, args jsonb, args_digest text,
               writes jsonb, pressed_at timestamptz, last_mark_at timestamptz, tag_untrusted boolean, refused text)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  press_ttl constant interval := interval '15 minutes';
  max_turn_age constant interval := interval '3 hours';
  v_ws uuid;
  v_turn uuid;
  v_turn_created timestamptz;
  v_turn_conv uuid;
  v_member uuid;
  v_lease timestamptz;
  c ask_presses%rowtype;
  v_seat text;
  v_last timestamptz;
  v_unstamped boolean;
  v_scopes text[];
  v_id uuid := gen_random_uuid();
  v_expires timestamptz;
begin
  if p_token_id is null or p_token_id !~ '^[0-9a-f]{12}$' or p_secret_hash is null or p_secret_hash !~ '^[0-9a-f]{64}$' then
    return query select null::uuid, null::timestamptz, null::uuid, null::text, null::jsonb, null::text, null::jsonb,
                        null::timestamptz, null::timestamptz, null::boolean, 'bad_token'::text;
    return;
  end if;
  select s.workspace_id, s.turn_id, t.created_at, t.conversation_id, t.member_id, s.lease_until
    into v_ws, v_turn, v_turn_created, v_turn_conv, v_member, v_lease
    from ask_steps s join ask_turns t on t.id = s.turn_id and t.workspace_id = s.workspace_id
   where s.id = p_step and s.kind = 'press' and s.status = 'running' and s.lease_owner = p_lease_owner
     and s.attempt = p_attempt and s.lease_until > now() and t.run_state = 'running'
     for update of s;
  if v_ws is null or v_turn_created <= now() - max_turn_age then
    return query select null::uuid, null::timestamptz, null::uuid, null::text, null::jsonb, null::text, null::jsonb,
                        null::timestamptz, null::timestamptz, null::boolean, 'no_lease'::text;
    return;
  end if;
  select * into c from ask_presses p where p.apply_step_id = p_step for update;
  if c.id is null then
    return query select null::uuid, null::timestamptz, null::uuid, null::text, null::jsonb, null::text, null::jsonb,
                        null::timestamptz, null::timestamptz, null::boolean, 'no_card'::text;
    return;
  end if;
  if c.state = 'applying' then
    return query select null::uuid, null::timestamptz, c.id, null::text, null::jsonb, null::text, null::jsonb,
                        null::timestamptz, null::timestamptz, null::boolean, 'already_sent'::text;
    return;
  end if;
  if c.state <> 'pressed' then
    return query select null::uuid, null::timestamptz, c.id, null::text, null::jsonb, null::text, null::jsonb,
                        null::timestamptz, null::timestamptz, null::boolean, 'not_pressed'::text;
    return;
  end if;
  if c.workspace_id <> v_ws or c.conversation_id <> v_turn_conv or c.pressed_by is distinct from c.member_id
     or v_member is distinct from c.member_id then
    update ask_presses set state = 'refused', result_code = 'card_mismatch', args = null, writes = null where id = c.id;
    return query select null::uuid, null::timestamptz, c.id, null::text, null::jsonb, null::text, null::jsonb,
                        null::timestamptz, null::timestamptz, null::boolean, 'card_mismatch'::text;
    return;
  end if;
  if c.pressed_at is null or c.pressed_at > now() or c.pressed_at <= now() - press_ttl then
    update ask_presses set state = 'expired', result_code = 'press_expired', args = null, writes = null where id = c.id;
    return query select null::uuid, null::timestamptz, c.id, null::text, null::jsonb, null::text, null::jsonb,
                        null::timestamptz, null::timestamptz, null::boolean, 'press_expired'::text;
    return;
  end if;
  v_scopes := public.ask_press_allowed_scopes(c.tool);
  if v_scopes is null then
    update ask_presses set state = 'refused', result_code = 'not_pressable', args = null, writes = null where id = c.id;
    return query select null::uuid, null::timestamptz, c.id, null::text, null::jsonb, null::text, null::jsonb,
                        null::timestamptz, null::timestamptz, null::boolean, 'not_pressable'::text;
    return;
  end if;
  v_seat := public.ask_press_seat_ok(c.workspace_id, c.member_id, c.tool);
  if v_seat is not null then
    update ask_presses set state = 'refused', result_code = v_seat, args = null, writes = null where id = c.id;
    return query select null::uuid, null::timestamptz, c.id, null::text, null::jsonb, null::text, null::jsonb,
                        null::timestamptz, null::timestamptz, null::boolean, v_seat;
    return;
  end if;
  select max(t.untrusted_at), bool_or(t.untrusted is true and t.untrusted_at is null)
    into v_last, v_unstamped
    from ask_turns t where t.conversation_id = c.conversation_id;
  if coalesce(v_unstamped, false) or (v_last is not null and v_last > c.pressed_at) then
    update ask_presses set state = 'refused', result_code = 'press_stale', args = null, writes = null where id = c.id;
    return query select null::uuid, null::timestamptz, c.id, null::text, null::jsonb, null::text, null::jsonb,
                        null::timestamptz, null::timestamptz, null::boolean, 'press_stale'::text;
    return;
  end if;
  update api_tokens set revoked_at = now() where workspace_id = v_ws and ask_step_id = p_step and revoked_at is null;
  delete from api_tokens k
   where k.workspace_id = v_ws and k.ask_step_id is not null and coalesce(k.revoked_at, k.expires_at) < now() - interval '1 day';
  v_expires := least(v_lease, c.pressed_at + press_ttl);
  insert into api_tokens (id, workspace_id, created_by, name, token_id, secret_hash, scopes, is_demo, created_at, expires_at,
                          ask_step_id, ask_press_id)
  values (v_id, v_ws, c.member_id, 'Ask press ' || c.id::text, p_token_id, p_secret_hash, v_scopes, false, now(), v_expires,
          p_step, c.id);
  update ask_presses set state = 'applying', sent_at = now(), token_id = p_token_id where id = c.id;
  return query select v_id, v_expires, c.id, c.tool, c.args, c.args_digest, c.writes, c.pressed_at, v_last,
                      (c.why = 'untrusted' or v_last is not null), null::text;
end;
$$;

drop function if exists public.ask_press_token_check(text, text, text);
create or replace function public.ask_press_token_check(p_token_id text, p_secret_hash text, p_tool text, p_digest text)
returns table (code text, tag_untrusted boolean)
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_press uuid;
  v_why text;
  v_conv uuid;
  v_pressed timestamptz;
  k api_tokens%rowtype;
  c ask_presses%rowtype;
begin
  update api_tokens t set revoked_at = now()
    from ask_presses p
   where t.token_id = p_token_id and t.secret_hash = p_secret_hash and t.ask_press_id = p.id and t.revoked_at is null
     and t.expires_at > now()
     and p.state = 'applying' and p.tool = p_tool and p.args_digest = p_digest
  returning p.id, p.why, p.conversation_id, p.pressed_at into v_press, v_why, v_conv, v_pressed;
  if v_press is not null then
    update ask_presses set spent_at = now() where id = v_press;
    return query select 'ok'::text,
      (v_why = 'untrusted' or exists (select 1 from ask_turns x where x.conversation_id = v_conv
                                        and (x.untrusted is true or x.untrusted_at is not null)));
    return;
  end if;
  select * into k from api_tokens where token_id = p_token_id and secret_hash = p_secret_hash;
  if k.id is null or k.ask_press_id is null then
    return query select 'not_press_token'::text, null::boolean;
    return;
  end if;
  if k.revoked_at is not null then
    return query select 'spent'::text, null::boolean;
    return;
  end if;
  update api_tokens set revoked_at = now() where id = k.id;
  if k.expires_at <= now() then
    return query select 'expired'::text, null::boolean;
    return;
  end if;
  select * into c from ask_presses where id = k.ask_press_id;
  if c.state is distinct from 'applying' then
    return query select 'spent'::text, null::boolean;
  elsif c.tool is distinct from p_tool then
    return query select 'wrong_tool'::text, null::boolean;
  else
    return query select 'wrong_args'::text, null::boolean;
  end if;
end;
$$;

create or replace function public.ask_finish_press(p_step uuid, p_lease_owner text, p_attempt integer, p_state text,
                                                   p_result_code text)
returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  c ask_presses%rowtype;
begin
  if p_state is null or p_state not in ('applied', 'refused', 'unknown', 'cancelled', 'expired') then
    return false;
  end if;
  select p.* into c from ask_presses p join ask_steps s on s.id = p.apply_step_id
   where p.apply_step_id = p_step and s.lease_owner = p_lease_owner and s.attempt = p_attempt
     for update of p;
  if c.id is null then
    return false;
  end if;
  if c.state = 'applying' and p_state = 'cancelled' and c.spent_at is not null then
    p_state := 'unknown';
    p_result_code := 'stopped_after_send';
  end if;
  update api_tokens set revoked_at = now() where ask_press_id = c.id and revoked_at is null;
  if c.state in ('applied', 'refused', 'unknown', 'expired', 'cancelled') then
    return false;
  end if;
  if (c.state = 'pressed' and p_state not in ('refused', 'expired', 'cancelled'))
     or (c.state = 'applying' and p_state not in ('applied', 'refused', 'unknown', 'cancelled')) then
    return false;
  end if;
  update ask_presses
     set state = p_state, result_code = case when p_state = 'applied' then null else p_result_code end,
         args = null, writes = case when p_state in ('applied', 'unknown') then writes else null end
   where id = c.id;
  return true;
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
  update ask_turns set untrusted = true, untrusted_at = now() where id = v_turn;
  return true;
end;
$$;

do $$
declare
  fn text;
  who text;
  worker_fns constant text[] := array[
    'public.ask_record_press_card(uuid, text, integer, integer, text, jsonb, text, jsonb, text)',
    'public.ask_mint_press_credential(uuid, text, integer, text, text)',
    'public.ask_finish_press(uuid, text, integer, text, text)'];
  dashboard_fns constant text[] := array[
    'public.ask_press_card(uuid, uuid, text, text, text)',
    'public.ask_close_conversation(uuid, uuid)',
    'public.ask_close_other_conversations(uuid, uuid, uuid)'];
  owner_fns constant text[] := array[
    'public.ask_press_token_check(text, text, text, text)',
    'public.ask_press_seat_ok(uuid, uuid, text)',
    'public.ask_press_allowed_scopes(text)',
    'public.ask_press_moves_forward()'];
begin
  foreach fn in array worker_fns || dashboard_fns || owner_fns loop
    execute format('revoke execute on function %s from public', fn);
    foreach who in array array['anon', 'authenticated', 'service_role', 'cvl_cron', 'cvl_dashboard', 'cvl_eraser',
                               'cvl_admin', 'cvl_ask_worker'] loop
      if exists (select 1 from pg_roles where rolname = who) then
        execute format('revoke execute on function %s from %I', fn, who);
      end if;
    end loop;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'cvl_ask_worker') then
    foreach fn in array worker_fns loop
      execute format('grant execute on function %s to cvl_ask_worker', fn);
    end loop;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    foreach fn in array dashboard_fns loop
      execute format('grant execute on function %s to cvl_dashboard', fn);
    end loop;
  end if;
end $$;

do $$
declare
  who text;
begin
  revoke all on ask_presses from public;
  foreach who in array array['anon', 'authenticated', 'service_role', 'cvl_cron', 'cvl_dashboard', 'cvl_eraser',
                             'cvl_admin', 'cvl_ask_worker'] loop
    if exists (select 1 from pg_roles where rolname = who) then
      execute format('revoke all on ask_presses from %I', who);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select (id, workspace_id, conversation_id, turn_id, member_id, tool, writes, args_digest, why, state,
                  proposed_at, pressed_at, pressed_by, apply_turn_id, finished_at, result_code) on ask_presses to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id, member_id, pressed_by), update (member_id, pressed_by), delete on ask_presses to cvl_eraser;
  end if;
end $$;
