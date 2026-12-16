alter table replay_recordings add column if not exists friction_counts real[];

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select (friction_counts), update (friction_counts) on table public.replay_recordings to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (friction_counts) on table public.replay_recordings to cvl_eraser;
  end if;
end $$;
