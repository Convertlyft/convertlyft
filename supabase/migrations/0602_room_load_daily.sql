set local lock_timeout = '3s';

create table if not exists room_load_daily (
  day          date not null,
  room         text not null check (room ~ '^(other|/[a-z0-9-]{1,40})$'),
  ws           text not null check (ws ~ '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|-)$'),
  win          text not null check (win in ('default', '1d', '7d', '30d', '90d', 'longer', 'since', 'other')),
  outcome      text not null check (outcome in ('ok', 'cached', 'too_slow', 'too_big', 'busy', 'archived', 'error', 'client', 'left')),
  n            bigint not null default 0 check (n >= 0),
  max_ms       integer not null default 0 check (max_ms >= 0),
  buckets      bigint[] not null check (cardinality(buckets) = 13),
  flush_failed bigint not null default 0 check (flush_failed >= 0),
  primary key (day, room, ws, win, outcome)
);
alter table room_load_daily enable row level security;
revoke all on table room_load_daily from public;

create or replace function room_load_pct(b bigint[], q double precision) returns text
  language sql immutable set search_path = pg_catalog as $$
  select case when x.i <= 12 then (array[100, 200, 500, 1000, 2000, 3000, 4000, 5000, 6000, 8000, 10000, 15000])[x.i]::text else '>15000' end
    from (select u.i, sum(u.v) over (order by u.i) as c, sum(u.v) over () as t from unnest(b) with ordinality as u (v, i)) x
   where x.t > 0 and x.c >= q * x.t
   order by x.i limit 1
$$;

create or replace function room_load_sum(acc bigint[], b bigint[]) returns bigint[]
  language sql immutable set search_path = pg_catalog as $$
  select array_agg(coalesce(x, 0) + coalesce(y, 0) order by i) from unnest(acc, b) with ordinality as z (x, y, i)
$$;
do $$ begin
  if not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
                  where s.nspname = 'public' and p.proname = 'room_load_buckets' and p.prokind = 'a') then
    create aggregate room_load_buckets (bigint[]) (sfunc = room_load_sum, stype = bigint[], initcond = '{0,0,0,0,0,0,0,0,0,0,0,0,0}');
  end if;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_proto_ro') then
    grant select on table public.room_load_daily to cvl_proto_ro;
  end if;
end $$;
