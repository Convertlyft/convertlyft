set lock_timeout = '5s';
alter table sessions add column if not exists is_visit boolean not null default true;
alter table sessions add column if not exists entry_channel_detail text;
alter table sessions add column if not exists entry_platform text;
alter table sessions add column if not exists entry_referring_domain text;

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
    if not new.is_internal and new.is_visit then
      insert into workspace_stats as st (workspace_id, sessions_total, last_seen_at)
      values (new.workspace_id, 1, new.last_at)
      on conflict (workspace_id) do update
        set sessions_total = st.sessions_total + 1,
            last_seen_at   = greatest(st.last_seen_at, excluded.last_seen_at);
    end if;
  elsif tg_op = 'UPDATE' then
    was := not old.is_internal and old.is_visit;
    now_counts := not new.is_internal and new.is_visit;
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
  elsif not old.is_internal and old.is_visit then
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
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.sessions'::regclass and tgname = 'sessions_count_visit') then
    create trigger sessions_count_visit
      after update of is_visit on sessions
      for each row when (old.is_visit is distinct from new.is_visit and old.is_internal is not distinct from new.is_internal)
      execute function workspace_stats_count_session();
  end if;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    execute 'grant select on public.sessions to cvl_cron';
  end if;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (is_visit, entry_channel_detail, entry_platform, entry_referring_domain) on table public.sessions to cvl_eraser;
  end if;
end $$;
