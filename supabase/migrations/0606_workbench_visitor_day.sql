create table if not exists wb_visitor_day (
  workspace_id        uuid not null references workspaces (id) on delete cascade,
  day                 date not null,
  visitor_id          uuid not null,
  visits              int not null,
  events              int not null,
  engaged_ms          bigint not null,
  converted           boolean not null,
  had_error           boolean not null,
  first_session_id    text not null,
  first_at            timestamptz not null,
  channel             text,
  channel_detail      text,
  utm_source          text,
  utm_campaign        text,
  referring_domain    text,
  landing             text,
  device              text,
  country             text,
  city                text,
  last_at             timestamptz not null,
  last_channel_detail text,
  browser             text,
  os                  text,
  language            text,
  attrs_from          text,
  attrs_lost          boolean not null default false,
  primary key (workspace_id, day, visitor_id)
);

create table if not exists wb_visitor_day_step (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  day          date not null,
  visitor_id   uuid not null,
  funnel_id    uuid not null,
  stage_id     uuid not null,
  currency     text not null default '',
  first_at     timestamptz not null,
  revenue      numeric,
  primary key (workspace_id, day, visitor_id, funnel_id, stage_id, currency)
);

create table if not exists wb_visitor_day_dirty (
  id           bigserial primary key,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  day          date not null,
  marked_at    timestamptz not null default clock_timestamp()
);
create index if not exists wb_visitor_day_dirty_ws on wb_visitor_day_dirty (workspace_id, day);

create table if not exists wb_visitor_day_state (
  workspace_id     uuid primary key references workspaces (id) on delete cascade,
  zone             text not null,
  through          timestamptz not null,
  updated_at       timestamptz not null default now(),
  built_at         timestamptz not null default now(),
  detector_at      timestamptz,
  detector_next    date,
  detector_fixed   int,
  detector_old     int
);

create or replace function wb_visitor_day_fix(p_ws uuid, p_zone text, p_lo date, p_hi date, p_visitors uuid[] default null)
returns int language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_n int; v_s int;
begin
  with s as (
    select s.visitor_id, (s.started_at at time zone p_zone)::date as day, s.session_id, s.started_at,
      coalesce(s.last_at, s.started_at) as last_at, s.event_count, s.engaged_ms, s.converted, s.crashed, s.had_exception,
      s.entry_channel, s.entry_channel_detail, s.entry_utm_source, s.entry_utm_campaign, s.entry_referring_domain,
      s.entry_path, s.entry_device, s.country, s.city
    from sessions s
    where s.workspace_id = p_ws
      and s.started_at >= (p_lo::timestamp at time zone p_zone) and s.started_at < ((p_hi + 1)::timestamp at time zone p_zone)
      and (p_visitors is null or s.visitor_id = any (p_visitors))
      and s.is_visit and not s.likely_bot and not s.is_internal and s.visitor_id is not null),
  t as (
    select day, visitor_id, count(*)::int as visits, coalesce(sum(event_count), 0)::int as events,
      coalesce(sum(engaged_ms), 0)::bigint as engaged_ms, coalesce(bool_or(converted), false) as converted,
      coalesce(bool_or(crashed or had_exception), false) as had_error, max(last_at) as last_at
    from s group by 1, 2),
  f as (select distinct on (day, visitor_id) * from s order by day, visitor_id, started_at, session_id),
  l as (select distinct on (day, visitor_id) day, visitor_id, entry_channel_detail from s
        order by day, visitor_id, started_at desc, session_id desc),
  want as (
    select p_ws as workspace_id, t.day, t.visitor_id, t.visits, t.events, t.engaged_ms, t.converted, t.had_error,
      f.session_id as first_session_id, f.started_at as first_at, f.entry_channel as channel,
      f.entry_channel_detail as channel_detail, f.entry_utm_source as utm_source, f.entry_utm_campaign as utm_campaign,
      f.entry_referring_domain as referring_domain, f.entry_path as landing, f.entry_device as device, f.country, f.city,
      t.last_at, l.entry_channel_detail as last_channel_detail
    from t join f using (day, visitor_id) join l using (day, visitor_id)),
  up as (
    insert into wb_visitor_day as d (workspace_id, day, visitor_id, visits, events, engaged_ms, converted, had_error,
      first_session_id, first_at, channel, channel_detail, utm_source, utm_campaign, referring_domain, landing, device,
      country, city, last_at, last_channel_detail)
    select * from want
    on conflict (workspace_id, day, visitor_id) do update set
      visits = excluded.visits, events = excluded.events, engaged_ms = excluded.engaged_ms, converted = excluded.converted,
      had_error = excluded.had_error, first_session_id = excluded.first_session_id, first_at = excluded.first_at,
      channel = excluded.channel, channel_detail = excluded.channel_detail, utm_source = excluded.utm_source,
      utm_campaign = excluded.utm_campaign, referring_domain = excluded.referring_domain, landing = excluded.landing,
      device = excluded.device, country = excluded.country, city = excluded.city, last_at = excluded.last_at,
      last_channel_detail = excluded.last_channel_detail
    where (d.visits, d.events, d.engaged_ms, d.converted, d.had_error, d.first_session_id, d.first_at, d.channel,
           d.channel_detail, d.utm_source, d.utm_campaign, d.referring_domain, d.landing, d.device, d.country, d.city,
           d.last_at, d.last_channel_detail)
      is distinct from
          (excluded.visits, excluded.events, excluded.engaged_ms, excluded.converted, excluded.had_error,
           excluded.first_session_id, excluded.first_at, excluded.channel, excluded.channel_detail, excluded.utm_source,
           excluded.utm_campaign, excluded.referring_domain, excluded.landing, excluded.device, excluded.country,
           excluded.city, excluded.last_at, excluded.last_channel_detail)
    returning 1),
  gone as (
    delete from wb_visitor_day d
    where d.workspace_id = p_ws and d.day between p_lo and p_hi
      and (p_visitors is null or d.visitor_id = any (p_visitors))
      and not exists (select 1 from want w where w.day = d.day and w.visitor_id = d.visitor_id)
    returning 1)
  select (select count(*) from up) + (select count(*) from gone) into v_n;

  with want as (
    select (e.occurred_at at time zone p_zone)::date as day, e.visitor_id, st.funnel_id, e.stage_id,
      coalesce(case when e.properties ->> 'currency' ~ '^[A-Z]{3}$' then e.properties ->> 'currency' end, '') as currency,
      min(e.occurred_at) as first_at,
      sum(case when jsonb_typeof(e.properties -> 'revenue') = 'number' then (e.properties ->> 'revenue')::numeric end) as revenue
    from events_v2 e
    join stages st on st.id = e.stage_id
    join sessions s on s.workspace_id = e.workspace_id and s.session_id = e.session_id
    where e.workspace_id = p_ws and e.stage_id is not null and not e.is_internal
      and e.occurred_at >= (p_lo::timestamp at time zone p_zone) and e.occurred_at < ((p_hi + 1)::timestamp at time zone p_zone)
      and (p_visitors is null or e.visitor_id = any (p_visitors))
      and s.is_visit and not s.likely_bot and not s.is_internal
    group by 1, 2, 3, 4, 5),
  up as (
    insert into wb_visitor_day_step as d (workspace_id, day, visitor_id, funnel_id, stage_id, currency, first_at, revenue)
    select p_ws, day, visitor_id, funnel_id, stage_id, currency, first_at, revenue from want
    on conflict (workspace_id, day, visitor_id, funnel_id, stage_id, currency) do update
      set first_at = excluded.first_at, revenue = excluded.revenue
      where (d.first_at, d.revenue) is distinct from (excluded.first_at, excluded.revenue)
    returning 1),
  gone as (
    delete from wb_visitor_day_step d
    where d.workspace_id = p_ws and d.day between p_lo and p_hi
      and (p_visitors is null or d.visitor_id = any (p_visitors))
      and not exists (select 1 from want w where (w.day, w.visitor_id, w.funnel_id, w.stage_id, w.currency)
                                              = (d.day, d.visitor_id, d.funnel_id, d.stage_id, d.currency))
    returning 1)
  select (select count(*) from up) + (select count(*) from gone) into v_s;
  return v_n + v_s;
end $$;

create or replace function wb_visitor_day_claim(p_ws uuid, p_lo date, p_hi date, p_n int, out p_days date[], out p_visitors uuid[])
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  with c as (
    select d3.day, d3.visitor_id from wb_visitor_day d3
    where d3.workspace_id = p_ws and d3.day between p_lo and p_hi and d3.attrs_from is distinct from d3.first_session_id
    order by random() limit greatest(p_n, 0)),
  u as (
    update wb_visitor_day d set browser = null, os = null, language = null, attrs_from = d.first_session_id, attrs_lost = true
    from c where d.workspace_id = p_ws and d.day = c.day and d.visitor_id = c.visitor_id
    returning d.day, d.visitor_id)
  select coalesce(array_agg(day), '{}'), coalesce(array_agg(visitor_id), '{}') into p_days, p_visitors from u;
end $$;

create or replace function wb_visitor_day_lookups(p_ws uuid, p_days date[], p_visitors uuid[])
returns int language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_n int;
begin
  update wb_visitor_day d set browser = a.browser, os = a.os, language = a.language, attrs_lost = false
  from (
    select d2.day, d2.visitor_id, x.browser, x.os, x.language
    from unnest(p_days, p_visitors) k(day, visitor_id)
    join wb_visitor_day d2 on d2.workspace_id = p_ws and d2.day = k.day and d2.visitor_id = k.visitor_id
      and d2.attrs_lost and d2.attrs_from = d2.first_session_id
    left join lateral (
      select case when e.properties ->> 'browser' in ('edge', 'chrome', 'firefox', 'opera', 'ios_webview', 'safari', 'other')
               then e.properties ->> 'browser' end as browser,
             case when e.properties ->> 'os' in ('windows', 'android', 'ios', 'macos', 'linux', 'other')
               then e.properties ->> 'os' end as os,
             case when e.properties ->> 'language' ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$'
               then e.properties ->> 'language' end as language
      from events_v2 e
      where e.workspace_id = p_ws and e.session_id = d2.first_session_id
        and e.received_at >= d2.first_at - interval '10 minutes' and e.received_at < d2.last_at + interval '1 hour'
        and e.properties ? 'browser'
      order by e.received_at
      limit 1) x on true) a
  where d.workspace_id = p_ws and d.day = a.day and d.visitor_id = a.visitor_id;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function wb_visitor_day_span(p_day date, p_zone text, out lo date, out hi date)
language sql immutable set search_path = public, pg_temp
as $$ select (p_day::timestamp at time zone 'UTC' at time zone p_zone)::date,
             (((p_day + 1)::timestamp - interval '1 microsecond') at time zone 'UTC' at time zone p_zone)::date $$;

create or replace function wb_visitor_day_open(p_ws uuid, p_mode text, p_now timestamptz)
returns int language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_zone    text := coalesce((select report_timezone from workspaces where id = p_ws), 'UTC');
  v_state   wb_visitor_day_state;
  v_through timestamptz := p_now - interval '5 minutes';
  v_today   date := (p_now at time zone v_zone)::date;
  v_vis     uuid[];
  v_n       int := 0;
begin
  select * into v_state from wb_visitor_day_state where workspace_id = p_ws for update;
  if v_state is null or v_state.zone <> v_zone
     or (select count(*) from wb_visitor_day_dirty q where q.workspace_id = p_ws) >= 5000 then
    delete from wb_visitor_day_dirty where workspace_id = p_ws;
    insert into wb_visitor_day_dirty (workspace_id, day)
    select distinct p_ws, (started_at at time zone 'UTC')::date from sessions where workspace_id = p_ws;
    insert into wb_visitor_day_state as s (workspace_id, zone, through, updated_at, built_at) values (p_ws, v_zone, v_through, p_now, p_now)
      on conflict (workspace_id) do update set zone = excluded.zone, through = excluded.through, updated_at = excluded.updated_at;
    return 0;
  end if;
  if p_mode = 'tick' and v_through > v_state.through then
    select array_agg(distinct e.visitor_id) into v_vis from events_v2 e
    where e.workspace_id = p_ws and e.received_at > v_state.through and e.received_at <= v_through and e.visitor_id is not null;
    if v_vis is not null then
      v_n := wb_visitor_day_fix(p_ws, v_zone, v_today - 1, v_today, v_vis);
      update wb_visitor_day d set browser = a.browser, os = a.os, language = a.language, attrs_from = d.first_session_id
      from (select distinct on (e.session_id) e.session_id,
              case when e.properties ->> 'browser' in ('edge', 'chrome', 'firefox', 'opera', 'ios_webview', 'safari', 'other')
                then e.properties ->> 'browser' end as browser,
              case when e.properties ->> 'os' in ('windows', 'android', 'ios', 'macos', 'linux', 'other')
                then e.properties ->> 'os' end as os,
              case when e.properties ->> 'language' ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$'
                then e.properties ->> 'language' end as language
            from events_v2 e
            where e.workspace_id = p_ws and e.received_at > v_state.through and e.received_at <= v_through
              and e.session_id is not null and e.properties ? 'browser'
            order by e.session_id, e.received_at) a
      where d.workspace_id = p_ws and d.day between v_today - 1 and v_today and d.first_session_id = a.session_id
        and d.attrs_from is distinct from d.first_session_id;
      insert into wb_visitor_day_dirty (workspace_id, day)
      select distinct p_ws, (s.started_at at time zone 'UTC')::date from sessions s
      where s.workspace_id = p_ws and s.visitor_id = any (v_vis)
        and s.started_at < ((v_today - 1)::timestamp at time zone v_zone)
        and s.session_id in (select e.session_id from events_v2 e where e.workspace_id = p_ws
          and e.received_at > v_state.through and e.received_at <= v_through and e.session_id is not null);
    end if;
    update wb_visitor_day_state set through = v_through where workspace_id = p_ws;
  elsif p_mode = 'nightly' then
    v_n := wb_visitor_day_fix(p_ws, v_zone, v_today - 2, v_today - 1);
  end if;
  update wb_visitor_day_state set updated_at = p_now where workspace_id = p_ws;
  return v_n;
end $$;

create or replace function wb_visitor_day_marked(p_ws uuid, p_day date, p_id bigint)
returns int language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_zone text := (select zone from wb_visitor_day_state where workspace_id = p_ws);
  v_n    int;
begin
  select wb_visitor_day_fix(p_ws, v_zone, x.lo, x.hi) into v_n from wb_visitor_day_span(p_day, v_zone) x;
  delete from wb_visitor_day_dirty where workspace_id = p_ws and day = p_day and id <= p_id;
  return v_n;
end $$;

create or replace function wb_visitor_day_check_day(p_ws uuid, p_day date)
returns int language sql security definer set search_path = public, pg_temp
as $$ select wb_visitor_day_fix(p_ws, (select zone from wb_visitor_day_state where workspace_id = p_ws), p_day, p_day) $$;

create or replace function wb_visitor_day_on() returns boolean
language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce((select enabled from runtime_flags where name = 'wb_visitor_day_marks'), false) $$;

create or replace procedure wb_visitor_day_run(p_mode text default 'tick', p_now timestamptz default now(), inout p_result jsonb default null,
  p_budget_ms int default 90000, p_lookups int default 200, p_batch int default 25)
language plpgsql
as $$
declare
  v_min      int := extract(hour from p_now at time zone 'UTC')::int * 60 + extract(minute from p_now at time zone 'UTC')::int;
  v_today    date := (p_now at time zone 'UTC')::date;
  v_deadline timestamptz := clock_timestamp() + make_interval(secs => p_budget_ms / 1000.0);
  v_steps    int := 0;
  v_fixed    int := 0;
  v_days     int := 0;
  v_checked  int := 0;
  v_looked   int := 0;
  v_failed   int := 0;
  v_partial  jsonb := '{}';
  v_cd       date[];
  v_cv       uuid[];
  v_left     int;
  v_take     int;
  v_pend     bigint;
  v_from     date;
  v_d        date;
  v_lo       date;
  v_hi       date;
  v_n        int;
  v_ok       boolean;
  s          record;
  r          record;
begin
  if p_mode not in ('tick', 'nightly', 'detector') then raise exception 'wb_visitor_day_run: unknown mode %', p_mode; end if;
  if not public.wb_visitor_day_on() then
    p_result := jsonb_build_object('off', true);
    return;
  end if;
  if pg_catalog.current_setting('statement_timeout') in ('0', '0ms', '0s') then
    raise exception 'wb_visitor_day_run: refusing to run without a statement_timeout';
  end if;
  if (v_min >= 120 and v_min < 270) or (v_min >= 285 and v_min < 391) or (v_min >= 415 and v_min < 485) then
    p_result := jsonb_build_object('closed', true);
    return;
  end if;
  perform pg_catalog.set_config('lock_timeout', '3s', false);

  if p_mode = 'detector' then
    for s in select st.workspace_id as id, st.detector_next from public.wb_visitor_day_state st
             where st.detector_next is not null or st.detector_at is null or st.detector_at < p_now - interval '5 days'
             order by st.detector_next is null, st.detector_at nulls first, st.workspace_id loop
      exit when (v_steps > 0 and clock_timestamp() >= v_deadline) or not public.wb_visitor_day_on();
      v_from := greatest(coalesce(s.detector_next, v_today - 35), v_today - 35);
      if s.detector_next is null then
        update public.wb_visitor_day_state set detector_next = v_from, detector_fixed = 0, detector_old = 0 where workspace_id = s.id;
        commit;
      end if;
      v_d := v_from;
      v_ok := true;
      while v_d <= v_today - 1 loop
        exit when (v_steps > 0 and clock_timestamp() >= v_deadline) or not public.wb_visitor_day_on();
        begin
          v_n := public.wb_visitor_day_check_day(s.id, v_d);
          update public.wb_visitor_day_state set detector_next = v_d + 1, detector_fixed = detector_fixed + v_n,
            detector_old = detector_old + case when v_d < v_today - 2 then v_n else 0 end
          where workspace_id = s.id;
          v_fixed := v_fixed + v_n;
          v_checked := v_checked + 1;
        exception when others then
          v_failed := v_failed + 1;
          v_ok := false;
          raise warning 'wb_visitor_day detector % %: % %', s.id, v_d, sqlstate, sqlerrm;
        end;
        commit;
        v_steps := v_steps + 1;
        exit when not v_ok;
        v_d := v_d + 1;
      end loop;
      if v_ok and v_d > v_today - 1 then
        update public.wb_visitor_day_state set detector_at = p_now, detector_next = null, updated_at = p_now where workspace_id = s.id;
        commit;
      else
        v_partial := v_partial || jsonb_build_object(s.id::text, v_d::text);
      end if;
    end loop;
    p_result := jsonb_build_object('fixed', v_fixed, 'checked_days', v_checked, 'failed', v_failed, 'partial', v_partial);
    if v_failed > 0 then
      raise exception 'wb_visitor_day_run detector: % step(s) failed (their warnings name them); %', v_failed, p_result;
    end if;
    return;
  end if;

  for s in select w.id from public.workspaces w left join public.wb_visitor_day_state st on st.workspace_id = w.id
           order by st.updated_at nulls first, w.id loop
    exit when (v_steps > 0 and clock_timestamp() >= v_deadline) or not public.wb_visitor_day_on();
    begin
      v_fixed := v_fixed + public.wb_visitor_day_open(s.id, p_mode, p_now);
    exception when others then
      v_failed := v_failed + 1;
      raise warning 'wb_visitor_day % %: % %', p_mode, s.id, sqlstate, sqlerrm;
    end;
    commit;
    v_steps := v_steps + 1;
    if p_mode = 'nightly' or not exists (select 1 from public.rollup_state where workspace_id = s.id and status = 'building') then
      for r in select q.day, max(q.id) as id from public.wb_visitor_day_dirty q
               where q.workspace_id = s.id and (p_mode = 'nightly' or q.day >= v_today - 7)
               group by q.day order by q.day desc loop
        exit when (v_steps > 0 and clock_timestamp() >= v_deadline) or not public.wb_visitor_day_on();
        v_ok := true;
        begin
          v_fixed := v_fixed + public.wb_visitor_day_marked(s.id, r.day, r.id);
          v_days := v_days + 1;
        exception when others then
          v_failed := v_failed + 1;
          v_ok := false;
          raise warning 'wb_visitor_day % % %: % %', p_mode, s.id, r.day, sqlstate, sqlerrm;
        end;
        commit;
        v_steps := v_steps + 1;
        continue when not v_ok or p_lookups <= 0;
        select x.lo, x.hi into v_lo, v_hi from public.wb_visitor_day_span(r.day,
          (select zone from public.wb_visitor_day_state where workspace_id = s.id)) x;
        continue when not exists (select 1 from public.wb_visitor_day d where d.workspace_id = s.id
          and d.day between v_lo and v_hi and d.attrs_from is distinct from d.first_session_id);
        insert into public.wb_visitor_day_dirty (workspace_id, day) values (s.id, r.day) returning id into v_pend;
        commit;
        v_left := p_lookups;
        loop
          exit when clock_timestamp() >= v_deadline or not public.wb_visitor_day_on();
          v_take := least(v_left, greatest(p_batch, 1));
          begin
            select c.p_days, c.p_visitors into v_cd, v_cv from public.wb_visitor_day_claim(s.id, v_lo, v_hi, v_take) c;
          exception when others then
            v_failed := v_failed + 1;
            v_cd := null;
            raise warning 'wb_visitor_day claim % %: % %', s.id, r.day, sqlstate, sqlerrm;
          end;
          commit;
          exit when v_cd is null;
          if cardinality(v_cd) > 0 then
            begin
              v_n := public.wb_visitor_day_lookups(s.id, v_cd, v_cv);
              v_looked := v_looked + v_n;
            exception when others then
              v_failed := v_failed + 1;
              raise warning 'wb_visitor_day lookups % %: % %', s.id, r.day, sqlstate, sqlerrm;
            end;
            commit;
          end if;
          v_left := v_left - v_take;
          if cardinality(v_cd) < v_take or v_left <= 0 then
            delete from public.wb_visitor_day_dirty where id = v_pend;
            commit;
            exit;
          end if;
        end loop;
      end loop;
    end if;
  end loop;
  p_result := jsonb_build_object('fixed', v_fixed, 'marked_days', v_days, 'looked_up', v_looked, 'failed', v_failed);
  if v_failed > 0 then
    raise exception 'wb_visitor_day_run %: % step(s) failed (their warnings name them); %', p_mode, v_failed, p_result;
  end if;
end $$;

create or replace function wb_visitor_day_detector_check(p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare v jsonb;
begin
  select jsonb_object_agg(workspace_id::text, detector_old) into v from wb_visitor_day_state
  where detector_old > 0 and detector_at > p_now - interval '1 day';
  if v is not null then
    raise exception 'wb_visitor_day detector fixed rows older than 2 days: a write path changed sessions without a mark %', v;
  end if;
  select jsonb_object_agg(workspace_id::text, jsonb_build_object('checked_whole', detector_at, 'next_day', detector_next)) into v
  from wb_visitor_day_state
  where built_at < p_now - interval '10 days' and (detector_at is null or detector_at < p_now - interval '10 days');
  if v is not null then
    raise exception 'wb_visitor_day detector: sites not checked whole in 10 days %', v;
  end if;
  if (select count(*) from wb_visitor_day_dirty) > 100000 then
    raise exception 'wb_visitor_day queue holds more than 100,000 marks: is the job unscheduled with the flag wb_visitor_day_marks still on?';
  end if;
  return '{}'::jsonb;
end $$;

create or replace function wb_visitor_day_off()
returns jsonb language plpgsql set search_path = public, pg_temp
as $$
declare
  v_jobs int := 0;
  j      text;
begin
  update runtime_flags set enabled = false where name = 'wb_visitor_day_marks';
  if to_regclass('cron.job') is not null then
    for j in select jobname from cron.job where jobname in ('wb_visitor_day_refresh', 'wb_visitor_day_nightly',
               'wb_visitor_day_detector', 'wb_visitor_day_detector_check') loop
      perform cron.unschedule(j);
      v_jobs := v_jobs + 1;
    end loop;
  end if;
  return jsonb_build_object('flag', false, 'unscheduled', v_jobs);
end $$;

alter table wb_visitor_day enable row level security;
alter table wb_visitor_day_step enable row level security;
alter table wb_visitor_day_dirty enable row level security;
alter table wb_visitor_day_state enable row level security;
revoke all on function wb_visitor_day_fix(uuid, text, date, date, uuid[]), wb_visitor_day_claim(uuid, date, date, int),
  wb_visitor_day_lookups(uuid, date[], uuid[]), wb_visitor_day_span(date, text),
  wb_visitor_day_open(uuid, text, timestamptz), wb_visitor_day_marked(uuid, date, bigint), wb_visitor_day_check_day(uuid, date),
  wb_visitor_day_detector_check(timestamptz), wb_visitor_day_off(), wb_visitor_day_on() from public;
revoke all on procedure wb_visitor_day_run(text, timestamptz, jsonb, int, int, int) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') and exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on wb_visitor_day, wb_visitor_day_step, wb_visitor_day_dirty, wb_visitor_day_state from anon, authenticated;
    revoke all on sequence wb_visitor_day_dirty_id_seq from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    revoke all on wb_visitor_day, wb_visitor_day_step, wb_visitor_day_dirty, wb_visitor_day_state from cvl_cron;
    grant insert (workspace_id, day) on wb_visitor_day_dirty to cvl_cron;
    grant usage on sequence wb_visitor_day_dirty_id_seq to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    revoke all on wb_visitor_day, wb_visitor_day_step, wb_visitor_day_dirty, wb_visitor_day_state from cvl_eraser;
    grant select (workspace_id, day, visitor_id, visits, events, engaged_ms, converted, had_error, first_session_id,
                  first_at, channel, channel_detail, utm_source, utm_campaign, referring_domain, landing, device,
                  country, city, last_at, last_channel_detail, browser, os, language, attrs_from, attrs_lost), delete
      on wb_visitor_day to cvl_eraser;
    grant select (workspace_id, day, visitor_id, funnel_id, stage_id, currency, first_at, revenue), delete
      on wb_visitor_day_step to cvl_eraser;
    grant select (workspace_id), delete on wb_visitor_day_dirty, wb_visitor_day_state to cvl_eraser;
  end if;
  if exists (select 1 from pg_roles where rolname = 'workbench_reader') then
    grant select on wb_visitor_day, wb_visitor_day_step, wb_visitor_day_state to workbench_reader;
    drop policy if exists wb_visitor_day_reader on wb_visitor_day;
    drop policy if exists wb_visitor_day_reader on wb_visitor_day_step;
    drop policy if exists wb_visitor_day_reader on wb_visitor_day_state;
    create policy wb_visitor_day_reader on wb_visitor_day for select to workbench_reader using (true);
    create policy wb_visitor_day_reader on wb_visitor_day_step for select to workbench_reader using (true);
    create policy wb_visitor_day_reader on wb_visitor_day_state for select to workbench_reader using (true);
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('wb_visitor_day_refresh', '*/15 * * * *',
      $c$call public.wb_visitor_day_run('tick')$c$);
    perform cron.schedule('wb_visitor_day_nightly', '37 9 * * *',
      $c$call public.wb_visitor_day_run('nightly')$c$);
    perform cron.schedule('wb_visitor_day_detector', '52 9 * * *',
      $c$call public.wb_visitor_day_run('detector')$c$);
    perform cron.schedule('wb_visitor_day_detector_check', '20 10 * * *',
      $c$select public.wb_visitor_day_detector_check()$c$);
  end if;
end $$;
