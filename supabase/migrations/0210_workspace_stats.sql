create table if not exists workspace_stats (
  workspace_id   uuid primary key references workspaces (id) on delete cascade,
  sessions_total bigint not null default 0,
  last_seen_at   timestamptz
);

alter table workspace_stats enable row level security;
do $$
begin
  revoke all on workspace_stats from anon, authenticated;
exception when undefined_object then
  null;
end $$;

create or replace function workspace_stats_count_session()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if not new.is_internal then
      insert into workspace_stats as st (workspace_id, sessions_total, last_seen_at)
      values (new.workspace_id, 1, new.last_at)
      on conflict (workspace_id) do update
        set sessions_total = st.sessions_total + 1,
            last_seen_at   = greatest(st.last_seen_at, excluded.last_seen_at);
    end if;
  elsif tg_op = 'UPDATE' then
    if new.is_internal then
      update workspace_stats set sessions_total = sessions_total - 1
       where workspace_id = new.workspace_id;
    else
      insert into workspace_stats as st (workspace_id, sessions_total, last_seen_at)
      values (new.workspace_id, 1, new.last_at)
      on conflict (workspace_id) do update
        set sessions_total = st.sessions_total + 1,
            last_seen_at   = greatest(st.last_seen_at, excluded.last_seen_at);
    end if;
  elsif not old.is_internal then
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
                  where tgrelid = 'public.sessions'::regclass and tgname = 'sessions_count_insert') then
    create trigger sessions_count_insert
      after insert on sessions
      for each row execute function workspace_stats_count_session();
  end if;
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.sessions'::regclass and tgname = 'sessions_count_internal') then
    create trigger sessions_count_internal
      after update of is_internal on sessions
      for each row when (old.is_internal is distinct from new.is_internal)
      execute function workspace_stats_count_session();
  end if;
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.sessions'::regclass and tgname = 'sessions_count_delete') then
    create trigger sessions_count_delete
      after delete on sessions
      for each row execute function workspace_stats_count_session();
  end if;

  insert into workspace_stats as st (workspace_id, sessions_total, last_seen_at)
  select w.id, count(s.session_id), max(s.last_at)
    from workspaces w
    left join sessions s on s.workspace_id = w.id and not s.is_internal
   group by w.id
  on conflict (workspace_id) do update
    set sessions_total = excluded.sessions_total,
        last_seen_at   = excluded.last_seen_at;
end $$;

comment on table workspace_stats is
  'Per-site running totals for the workspace switcher (0210): sessions_total = non-internal sessions, kept by triggers on sessions; last_seen_at = newest counted visit start.';
