set lock_timeout = '2s';

alter table public.events_v2 add column if not exists first_touch_from_visitor boolean not null default false;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (first_touch_from_visitor) on table public.events_v2 to cvl_eraser;
  end if;
end $$;

create or replace function public.cvl_events_partition_attach(p_partition text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  lo date;
  hi date;
  attached boolean;
begin
  if p_partition !~ '^events_v2_p[0-9]{6}01$' then
    raise exception 'not an events partition name: %', p_partition;
  end if;
  lo := to_date(substr(p_partition, 12, 8), 'YYYYMMDD');
  hi := (lo + interval '1 month')::date;
  if to_regclass('public.' || p_partition) is not null then
    select exists (select 1 from pg_catalog.pg_inherits
                    where inhrelid = ('public.' || p_partition)::regclass
                      and inhparent = 'public.events_v2'::regclass) into attached;
    if attached then
      return false;
    end if;
    execute format('alter table public.%I add column if not exists first_touch_from_visitor boolean not null default false', p_partition);
    execute format('alter table public.events_v2 attach partition public.%I for values from (%L) to (%L)', p_partition, lo, hi);
  else
    execute format('create table public.%I partition of public.events_v2 for values from (%L) to (%L)', p_partition, lo, hi);
  end if;
  perform public.lock_events_v2_partitions();
  return true;
end
$$;
