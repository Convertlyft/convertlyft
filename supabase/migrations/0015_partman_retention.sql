do $$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_partman') then
    return;
  end if;

  create schema if not exists partman;
  create extension if not exists pg_partman schema partman;

  lock table events_v2 in access exclusive mode;

  create table events_v2_hold (like events_v2);
  with moved as (
    delete from events_v2_default where true returning *
  )
  insert into events_v2_hold select * from moved;

  perform partman.create_parent(
    p_parent_table  := 'public.events_v2',
    p_control       := 'received_at',
    p_interval      := '1 month',
    p_premake       := 2,
    p_default_table := false
  );

  update partman.part_config
    set retention = '12 months',
        retention_keep_table = true
    where parent_table = 'public.events_v2';

  insert into events_v2 select * from events_v2_hold;
  drop table events_v2_hold;

  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule(
      'partman-maintenance',
      '0 3 * * *',
      'CALL partman.run_maintenance_proc()'
    );
  end if;
end $$;
