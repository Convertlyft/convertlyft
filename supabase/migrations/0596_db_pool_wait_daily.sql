create table if not exists db_pool_wait_daily (
  day          date not null,
  kind         text not null check (kind ~ '^(other|/[A-Za-z0-9/_.:\[\]-]{0,118})$'),
  pool         text not null check (pool ~ '^[a-z_]{1,32}$'),
  n            bigint not null default 0 check (n >= 0),
  busy         bigint not null default 0 check (busy >= 0),
  max_ms       integer not null default 0 check (max_ms >= 0),
  buckets      bigint[] not null check (cardinality(buckets) = 13),
  flush_failed bigint not null default 0 check (flush_failed >= 0),
  primary key (day, kind, pool)
);
alter table db_pool_wait_daily enable row level security;
revoke all on table db_pool_wait_daily from public;

create or replace function db_pool_wait_pct(b bigint[], q double precision) returns text
  language sql immutable set search_path = pg_catalog as $$
  select case when x.i <= 12 then (array[1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 3000])[x.i]::text else '>3000' end
    from (select u.i, sum(u.v) over (order by u.i) as c, sum(u.v) over () as t from unnest(b) with ordinality as u (v, i)) x
   where x.t > 0 and x.c >= q * x.t
   order by x.i limit 1
$$;
