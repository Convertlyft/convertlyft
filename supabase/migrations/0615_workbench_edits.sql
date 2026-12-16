set local lock_timeout = '3s';

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'workbench_editor') then
    create role workbench_editor login noinherit nobypassrls;
  end if;
end $$;
alter role workbench_editor with login noinherit nobypassrls;
alter role workbench_editor set statement_timeout = '300s';
alter role workbench_editor set idle_in_transaction_session_timeout = '60s';

create table if not exists operator.workbench_edits (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind         text not null check (kind in ('retag', 'bot', 'internal', 'event')),
  spec         jsonb not null,
  window_from  timestamptz not null,
  window_to    timestamptz not null,
  sentence     text not null check (length(sentence) between 1 and 2000),
  expected     integer not null,
  visits       integer not null,
  events       integer not null,
  approved_by  text not null check (length(approved_by) between 1 and 320),
  applied_at   timestamptz not null default now(),
  undone_by    text check (undone_by is null or length(undone_by) between 1 and 320),
  undone_at    timestamptz,
  restored     integer,
  skipped      integer
);
create index if not exists workbench_edits_ws on operator.workbench_edits (workspace_id, applied_at desc);

create table if not exists operator.workbench_edit_rows (
  edit_id      uuid not null references operator.workbench_edits(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  session_id   text not null,
  old          jsonb not null,
  old_events   jsonb not null default '[]'::jsonb,
  primary key (edit_id, session_id)
);
create index if not exists workbench_edit_rows_ws on operator.workbench_edit_rows (workspace_id, session_id);

alter table operator.workbench_edits enable row level security;
alter table operator.workbench_edit_rows enable row level security;
drop policy if exists workbench_edits_reader on operator.workbench_edits;
create policy workbench_edits_reader on operator.workbench_edits for select to workbench_reader using (true);

create or replace view operator.workbench_edit_active with (security_invoker = true) as
select r.workspace_id, r.session_id,
       case e.kind when 'retag' then 'channel' when 'bot' then 'likely_bot' when 'internal' then 'is_internal' else 'converted' end as field,
       e.id as edit_id
  from operator.workbench_edit_rows r
  join operator.workbench_edits e on e.id = r.edit_id
 where e.undone_at is null;

create or replace function operator.wb_edit_apply(p_kind text, p_ws uuid, p_spec jsonb, p_from timestamptz, p_to timestamptz,
  p_expected integer, p_by text, p_sentence text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_keys constant text[] := array['channel', 'referrer', 'source', 'campaign', 'landing', 'country', 'device'];
  v_chans constant text[] := array['paid_search', 'paid_social', 'paid_shopping', 'paid_other', 'organic_search',
    'organic_social', 'organic_shopping', 'email', 'ai', 'referral', 'campaign', 'direct'];
  v_to text; v_chan text; v_land text; v_like text; v_event text; v_as text;
  v_n integer; v_ev integer; v_days integer; v_id uuid; k text;
  v_cap integer := least(50000, coalesce(nullif(current_setting('wb_edit.cap', true), '')::integer, 50000));
begin
  if p_kind is null or p_kind not in ('retag', 'bot', 'internal', 'event') then
    raise exception 'wb_edit: the kind is retag, bot, internal or event' using errcode = '22023';
  end if;
  if p_ws is null or p_from is null or p_to is null or p_to <= p_from or p_to > now() + interval '1 day' then
    raise exception 'wb_edit: the window must end after it starts, and not in the future' using errcode = '22023';
  end if;
  if p_to - p_from > interval '28 days' then
    raise exception 'wb_edit: an edit covers 28 days at most' using errcode = '22023';
  end if;
  if coalesce(length(trim(p_by)), 0) = 0 or length(p_by) > 320 or coalesce(length(p_sentence), 0) = 0 or length(p_sentence) > 2000 then
    raise exception 'wb_edit: say who approved it and what it does' using errcode = '22023';
  end if;
  if p_spec is null or jsonb_typeof(p_spec) <> 'object' then
    raise exception 'wb_edit: say which visits: one or more of %', array_to_string(v_keys, ', ') using errcode = '22023';
  end if;
  if p_kind = 'event' then
    v_event := p_spec->>'event'; v_as := p_spec->>'as';
    if (select count(*) from jsonb_object_keys(p_spec)) <> 2 or jsonb_typeof(p_spec->'event') <> 'string'
       or length(v_event) not between 1 and 200 or v_as is null or v_as not in ('conversion', 'not') then
      raise exception 'wb_edit: an event edit names the event and as = conversion or not, nothing else' using errcode = '22023';
    end if;
  end if;
  for k in select jsonb_object_keys(p_spec) loop
    exit when p_kind = 'event';
    if not (k = any(v_keys) or (k = 'to' and p_kind = 'retag'))
       or jsonb_typeof(p_spec->k) <> 'string' or length(p_spec->>k) not between 1 and 300 then
      raise exception 'wb_edit: say which visits: one or more of % (each a short text)', array_to_string(v_keys, ', ') using errcode = '22023';
    end if;
  end loop;
  if p_kind <> 'event' and not exists (select 1 from unnest(v_keys) x where p_spec ? x) then
    raise exception 'wb_edit: say which visits: one or more of %', array_to_string(v_keys, ', ') using errcode = '22023';
  end if;
  if p_kind = 'retag' then
    v_to := p_spec->>'to';
    if v_to is null or not (v_to = any(v_chans)) then
      raise exception 'wb_edit: the new channel is one of %', array_to_string(v_chans, ', ') using errcode = '22023';
    end if;
    v_chan := case when v_to like 'paid\_%' then 'paid' when v_to = 'organic_social' then 'social' when v_to = 'ai' then 'llm_referral'
                   when v_to = 'organic_shopping' then 'organic_search' else v_to end;
  end if;
  v_land := p_spec->>'landing';
  if v_land like '%/*' then
    v_like := replace(replace(replace(left(v_land, -1), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  perform pg_advisory_xact_lock(hashtext('wb_edit:' || p_ws::text));

  drop table if exists pg_temp.wb_edit_m;
  create temp table wb_edit_m on commit drop as
  select s.session_id, s.started_at, s.last_at, s.entry_channel, s.entry_channel_detail, s.converted
    from public.sessions s
   where s.workspace_id = p_ws and s.started_at >= p_from and s.started_at < p_to
     and s.is_visit and not s.likely_bot and not s.is_internal
     and s.last_at < now() - interval '30 minutes'
     and (p_kind <> 'bot' or not s.converted)
     and (p_spec->>'channel' is null or s.entry_channel_detail = p_spec->>'channel')
     and (p_spec->>'referrer' is null or s.entry_referring_domain = p_spec->>'referrer')
     and (p_spec->>'source' is null or s.entry_utm_source = p_spec->>'source')
     and (p_spec->>'campaign' is null or s.entry_utm_campaign = p_spec->>'campaign')
     and (p_spec->>'country' is null or s.country = p_spec->>'country')
     and (p_spec->>'device' is null or s.entry_device = p_spec->>'device')
     and (v_land is null or (case when v_like is not null then s.entry_path like v_like escape '\' else s.entry_path = v_land end))
     and (p_kind <> 'event' or (
       (case when v_as = 'conversion' then not s.converted else s.converted end)
       and exists (select 1 from public.events_v2 x where x.workspace_id = p_ws and x.session_id = s.session_id and x.event_key = v_event
                     and x.received_at >= s.started_at - interval '1 day' and x.received_at < s.last_at + interval '31 days')
       and (v_as = 'conversion' or not exists (
             select 1 from public.events_v2 x
               join public.stages st on st.id = x.stage_id and st.key = 'purchase'
               join public.funnels f on f.id = st.funnel_id and f.kind = 'stage_model'
              where x.workspace_id = p_ws and x.session_id = s.session_id and x.event_key <> v_event
                and x.received_at >= s.started_at - interval '1 day' and x.received_at < s.last_at + interval '31 days'))))
     for update of s;
  select count(*)::int into v_n from pg_temp.wb_edit_m;
  if v_n > v_cap then
    raise exception 'wb_edit: % visits match; an edit takes % at most', v_n, to_char(v_cap, 'FM999,999') using errcode = '22023';
  end if;
  if p_expected = -1 then
    return jsonb_build_object('visits', v_n, 'dry', true);
  end if;
  if v_n <> p_expected then
    raise exception 'wb_edit: the owner approved % visits; % now match. Preview again.', p_expected, v_n using errcode = '40001';
  end if;

  insert into operator.workbench_edits (workspace_id, kind, spec, window_from, window_to, sentence, expected, visits, events, approved_by)
  values (p_ws, p_kind, p_spec, p_from, p_to, p_sentence, p_expected, v_n, 0, p_by)
  returning id into v_id;

  insert into operator.workbench_edit_rows (edit_id, workspace_id, session_id, old, old_events)
  select v_id, p_ws, m.session_id,
         case p_kind when 'retag' then jsonb_build_object('entry_channel', m.entry_channel, 'entry_channel_detail', m.entry_channel_detail)
                     when 'bot' then jsonb_build_object('likely_bot', false) when 'internal' then jsonb_build_object('is_internal', false)
                     else jsonb_build_object('converted', m.converted) end,
         coalesce((select jsonb_agg(jsonb_build_object('e', e.event_id, 'r', e.received_at,
                     'v', case when p_kind = 'retag' then to_jsonb(e.channel_type) else to_jsonb(e.is_internal) end))
                     from public.events_v2 e
                    where e.workspace_id = p_ws and e.session_id = m.session_id
                      and e.received_at >= m.started_at - interval '1 day' and e.received_at < m.last_at + interval '31 days'
                      and case p_kind when 'retag' then e.channel_type is distinct from v_chan
                                      when 'internal' then e.is_internal is not true else false end), '[]'::jsonb)
    from pg_temp.wb_edit_m m;

  if p_kind = 'retag' then
    update public.sessions s set entry_channel_detail = v_to, entry_channel = v_chan
      from pg_temp.wb_edit_m m where s.workspace_id = p_ws and s.session_id = m.session_id;
    update public.events_v2 e
       set channel_type = v_chan,
           properties = case when e.properties ? 'channel_type' then jsonb_set(e.properties, '{channel_type}', to_jsonb(v_chan)) else e.properties end
      from (select (x->>'e')::uuid as event_id, (x->>'r')::timestamptz as received_at
              from operator.workbench_edit_rows r cross join lateral jsonb_array_elements(r.old_events) x where r.edit_id = v_id) o
     where e.workspace_id = p_ws and e.event_id = o.event_id and e.received_at = o.received_at;
  elsif p_kind = 'bot' then
    update public.sessions s set likely_bot = true
      from pg_temp.wb_edit_m m where s.workspace_id = p_ws and s.session_id = m.session_id;
  elsif p_kind = 'event' then
    update public.sessions s set converted = (v_as = 'conversion')
      from pg_temp.wb_edit_m m where s.workspace_id = p_ws and s.session_id = m.session_id;
  else
    update public.sessions s set is_internal = true
      from pg_temp.wb_edit_m m where s.workspace_id = p_ws and s.session_id = m.session_id;
    update public.events_v2 e set is_internal = true
      from (select (x->>'e')::uuid as event_id, (x->>'r')::timestamptz as received_at
              from operator.workbench_edit_rows r cross join lateral jsonb_array_elements(r.old_events) x where r.edit_id = v_id) o
     where e.workspace_id = p_ws and e.event_id = o.event_id and e.received_at = o.received_at and e.is_internal is not true;
  end if;

  select coalesce(sum(jsonb_array_length(old_events)), 0)::int into v_ev from operator.workbench_edit_rows where edit_id = v_id;
  update operator.workbench_edits set events = v_ev where id = v_id;
  with d as (
    insert into public.rollup_daily_dirty (workspace_id, day)
    select distinct p_ws, (m.started_at at time zone 'UTC')::date from pg_temp.wb_edit_m m
    on conflict (workspace_id, day) do update set marked_at = clock_timestamp()
    returning 1)
  select count(*)::int into v_days from d;
  insert into public.wb_visitor_day_dirty (workspace_id, day)
  select distinct p_ws, (m.started_at at time zone 'UTC')::date from pg_temp.wb_edit_m m;
  return jsonb_build_object('edit_id', v_id, 'visits', v_n, 'events', v_ev, 'days', v_days);
end $$;

create or replace function operator.wb_edit_undo(p_edit uuid, p_by text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e operator.workbench_edits;
  v_chan text; v_total integer; v_restored integer; v_events integer := 0;
begin
  if coalesce(length(trim(p_by)), 0) = 0 or length(p_by) > 320 then
    raise exception 'wb_edit: say who undoes it' using errcode = '22023';
  end if;
  select * into e from operator.workbench_edits where id = p_edit for update;
  if not found then raise exception 'wb_edit: no such edit' using errcode = '22023'; end if;
  if e.undone_at is not null then
    raise exception 'wb_edit: this edit was already undone at %', e.undone_at using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('wb_edit:' || e.workspace_id::text));
  if e.kind = 'retag' then
    v_chan := case when e.spec->>'to' like 'paid\_%' then 'paid' when e.spec->>'to' = 'organic_social' then 'social'
                   when e.spec->>'to' = 'ai' then 'llm_referral' when e.spec->>'to' = 'organic_shopping' then 'organic_search'
                   else e.spec->>'to' end;
  end if;

  drop table if exists pg_temp.wb_edit_u;
  create temp table wb_edit_u (session_id text primary key, started_at timestamptz) on commit drop;
  with u as (
    update public.sessions s
       set entry_channel_detail = case when e.kind = 'retag' then r.old->>'entry_channel_detail' else s.entry_channel_detail end,
           entry_channel = case when e.kind = 'retag' then r.old->>'entry_channel' else s.entry_channel end,
           likely_bot = case when e.kind = 'bot' then false else s.likely_bot end,
           is_internal = case when e.kind = 'internal' then false else s.is_internal end,
           converted = case when e.kind = 'event' then (r.old->>'converted')::boolean else s.converted end
      from operator.workbench_edit_rows r
     where r.edit_id = p_edit and s.workspace_id = e.workspace_id and s.session_id = r.session_id
       and case e.kind when 'retag' then s.entry_channel_detail = e.spec->>'to' and s.entry_channel = v_chan
                       when 'bot' then s.likely_bot when 'internal' then s.is_internal
                       else s.converted = (e.spec->>'as' = 'conversion') end
    returning s.session_id, s.started_at)
  insert into pg_temp.wb_edit_u select session_id, started_at from u;
  select count(*)::int into v_restored from pg_temp.wb_edit_u;
  select count(*)::int into v_total from operator.workbench_edit_rows where edit_id = p_edit;

  with o as (
    select (x->>'e')::uuid as event_id, (x->>'r')::timestamptz as received_at, x->'v' as v
      from operator.workbench_edit_rows r join pg_temp.wb_edit_u u on u.session_id = r.session_id
      cross join lateral jsonb_array_elements(r.old_events) x
     where r.edit_id = p_edit),
  w as (
    update public.events_v2 ev
       set channel_type = case when e.kind = 'retag' then o.v #>> '{}' else ev.channel_type end,
           properties = case when e.kind = 'retag' and ev.properties ? 'channel_type'
                             then jsonb_set(ev.properties, '{channel_type}', o.v) else ev.properties end,
           is_internal = case when e.kind = 'internal' then (o.v #>> '{}')::boolean else ev.is_internal end
      from o
     where ev.workspace_id = e.workspace_id and ev.event_id = o.event_id and ev.received_at = o.received_at
       and case e.kind when 'retag' then ev.channel_type = v_chan else ev.is_internal end
    returning 1)
  select count(*)::int into v_events from w;

  insert into public.rollup_daily_dirty (workspace_id, day)
  select distinct e.workspace_id, (u.started_at at time zone 'UTC')::date from pg_temp.wb_edit_u u
  on conflict (workspace_id, day) do update set marked_at = clock_timestamp();
  insert into public.wb_visitor_day_dirty (workspace_id, day)
  select distinct e.workspace_id, (u.started_at at time zone 'UTC')::date from pg_temp.wb_edit_u u;

  update operator.workbench_edits set undone_at = now(), undone_by = p_by, restored = v_restored, skipped = v_total - v_restored
   where id = p_edit;
  return jsonb_build_object('edit_id', p_edit, 'restored', v_restored, 'skipped', v_total - v_restored, 'events', v_events);
end $$;

revoke all on all tables in schema public, operator from workbench_editor;
revoke all on all sequences in schema public, operator from workbench_editor;
revoke all on all functions in schema public, operator from workbench_editor;
revoke all on schema public, operator from workbench_editor;
revoke all on table operator.workbench_edits, operator.workbench_edit_rows, operator.workbench_edit_active from public;
revoke all on function operator.wb_edit_apply(text, uuid, jsonb, timestamptz, timestamptz, integer, text, text) from public;
revoke all on function operator.wb_edit_undo(uuid, text) from public;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on table operator.workbench_edits, operator.workbench_edit_rows, operator.workbench_edit_active from %I', r);
      execute format('revoke all on function operator.wb_edit_apply(text, uuid, jsonb, timestamptz, timestamptz, integer, text, text) from %I', r);
      execute format('revoke all on function operator.wb_edit_undo(uuid, text) from %I', r);
    end if;
  end loop;
end $$;
grant usage on schema operator to workbench_editor;
grant execute on function operator.wb_edit_apply(text, uuid, jsonb, timestamptz, timestamptz, integer, text, text) to workbench_editor;
grant execute on function operator.wb_edit_undo(uuid, text) to workbench_editor;
grant select on table operator.workbench_edits to workbench_reader;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant usage on schema operator to cvl_eraser;
    grant select (workspace_id), delete on table operator.workbench_edits to cvl_eraser;
    grant select (edit_id, workspace_id, session_id, old, old_events), delete on table operator.workbench_edit_rows to cvl_eraser;
    grant select (approved_by, undone_by), update (approved_by, undone_by) on table operator.workbench_edits to cvl_eraser;
  end if;
end $$;
