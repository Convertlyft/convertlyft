set local lock_timeout = '3s';

alter table public.funnel_steps add column if not exists path_match text not null default 'contains';

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'funnel_steps_path_match_check') then
    alter table public.funnel_steps add constraint funnel_steps_path_match_check
      check (path_match = 'contains' or (path_match = 'section' and path_contains is not null));
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant insert (path_match) on table public.funnel_steps to cvl_cron;
  end if;
end $$;
