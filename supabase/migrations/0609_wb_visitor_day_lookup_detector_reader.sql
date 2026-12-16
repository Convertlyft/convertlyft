create or replace function wb_visitor_day_lookups(p_ws uuid, p_days date[], p_visitors uuid[])
returns int language plpgsql security definer set search_path = public, pg_temp set enable_bitmapscan = off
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
      from (select e2.received_at, e2.properties from events_v2 e2
            where e2.workspace_id = p_ws and e2.session_id = d2.first_session_id
              and e2.received_at >= d2.first_at - interval '10 minutes' and e2.received_at < d2.last_at + interval '1 hour'
              and e2.properties ? 'browser'
            offset 0) e
      order by e.received_at
      limit 1) x on true) a
  where d.workspace_id = p_ws and d.day = a.day and d.visitor_id = a.visitor_id;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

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
  v_skipped  int := 0;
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
    for s in select st.workspace_id as id, st.detector_next, st.zone from public.wb_visitor_day_state st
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
          if exists (select 1 from (select q.day from public.wb_visitor_day_dirty q
                                     where q.workspace_id = s.id and q.day between v_d - 1 and v_d + 1
                                    union all
                                    select m.day from public.rollup_daily_dirty m
                                     where m.workspace_id = s.id and m.day between v_d - 1 and v_d + 1) w
                     cross join lateral public.wb_visitor_day_span(w.day, s.zone) x
                     where v_d between x.lo and x.hi) then
            update public.wb_visitor_day_state set detector_next = v_d + 1 where workspace_id = s.id;
            v_skipped := v_skipped + 1;
          else
            v_n := public.wb_visitor_day_check_day(s.id, v_d);
            update public.wb_visitor_day_state set detector_next = v_d + 1, detector_fixed = detector_fixed + v_n,
              detector_old = detector_old + case when v_d < v_today - 2 then v_n else 0 end
            where workspace_id = s.id;
            v_fixed := v_fixed + v_n;
            v_checked := v_checked + 1;
          end if;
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
    p_result := jsonb_build_object('fixed', v_fixed, 'checked_days', v_checked, 'skipped_days', v_skipped, 'failed', v_failed, 'partial', v_partial);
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

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'workbench_reader') then
    grant select (workspace_id, day) on wb_visitor_day_dirty to workbench_reader;
    drop policy if exists wb_visitor_day_reader on wb_visitor_day_dirty;
    create policy wb_visitor_day_reader on wb_visitor_day_dirty for select to workbench_reader using (true);
  end if;
end $$;
