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
