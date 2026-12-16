set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function workspace_stats_count_session()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  was boolean;
  now_counts boolean;
begin
  if tg_op = 'INSERT' then
    if not new.is_internal and new.is_visit and not new.likely_bot then
      insert into workspace_stats as st (workspace_id, sessions_total, last_seen_at)
      values (new.workspace_id, 1, new.last_at)
      on conflict (workspace_id) do update
        set sessions_total = st.sessions_total + 1,
            last_seen_at   = greatest(st.last_seen_at, excluded.last_seen_at);
    end if;
  elsif tg_op = 'UPDATE' then
    was := not old.is_internal and old.is_visit and not old.likely_bot;
    now_counts := not new.is_internal and new.is_visit and not new.likely_bot;
    if was and not now_counts then
      update workspace_stats set sessions_total = sessions_total - 1
       where workspace_id = new.workspace_id;
    elsif now_counts and not was then
      insert into workspace_stats as st (workspace_id, sessions_total, last_seen_at)
      values (new.workspace_id, 1, new.last_at)
      on conflict (workspace_id) do update
        set sessions_total = st.sessions_total + 1,
            last_seen_at   = greatest(st.last_seen_at, excluded.last_seen_at);
    end if;
  elsif not old.is_internal and old.is_visit and not old.likely_bot then
    update workspace_stats set sessions_total = sessions_total - 1
     where workspace_id = old.workspace_id;
  end if;
  return null;
end;
$$;

do $$
begin
  revoke all on function workspace_stats_count_session() from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function workspace_stats_count_session() from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function workspace_stats_count_session() from service_role;
  end if;
end $$;

do $$
begin
  perform set_config('lock_timeout', '5s', true);
  lock table sessions in share row exclusive mode;

  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.sessions'::regclass and tgname = 'sessions_count_bot') then
    create trigger sessions_count_bot
      after update of likely_bot on sessions
      for each row when (old.likely_bot is distinct from new.likely_bot
                         and old.is_internal is not distinct from new.is_internal
                         and old.is_visit is not distinct from new.is_visit)
      execute function workspace_stats_count_session();
  end if;

  insert into workspace_stats as st (workspace_id, sessions_total, last_seen_at)
  select w.id, count(s.session_id), max(s.last_at)
    from workspaces w
    left join sessions s on s.workspace_id = w.id and not s.is_internal and s.is_visit and not s.likely_bot
   group by w.id
  on conflict (workspace_id) do update
    set sessions_total = excluded.sessions_total;
end $$;

comment on table workspace_stats is
  'Per-site running totals for the workspace switcher (0210, 0370, 0482): sessions_total = visits as Home counts them (is_visit, not internal, not a likely bot), kept by triggers on sessions; last_seen_at = newest counted visit.';
