do $$
begin
  if to_regclass('public.sessions') is null or to_regprocedure('public.workspace_stats_count_session()') is null then
    return;
  end if;
  perform set_config('lock_timeout', '5s', true);

  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.sessions'::regclass and tgname = 'sessions_count_bot_c') then
    create constraint trigger sessions_count_bot_c
      after update of likely_bot on sessions
      deferrable initially immediate
      for each row when (old.likely_bot is distinct from new.likely_bot
                         and old.is_internal is not distinct from new.is_internal
                         and old.is_visit is not distinct from new.is_visit)
      execute function workspace_stats_count_session();
  end if;
  if exists (select 1 from pg_trigger where tgrelid = 'public.sessions'::regclass
              and tgname = 'sessions_count_bot_c' and tgenabled = 'D') then
    alter table sessions enable trigger sessions_count_bot_c;
  end if;
  if exists (select 1 from pg_trigger where tgrelid = 'public.sessions'::regclass
              and tgname = 'sessions_count_bot' and tgenabled <> 'D') then
    alter table sessions disable trigger sessions_count_bot;
  end if;
end $$;
