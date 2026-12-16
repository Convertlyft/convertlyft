alter table replay_recordings add column if not exists object_path text;
alter table replay_recordings add column if not exists packed_at timestamptz;
comment on column replay_recordings.object_path is
  'The Storage object holding this recording''s chunks (bucket replays, 0269): <workspace>/<session>.json.gz. '
  'NULL while the chunks are still rows in replay_chunks.';
comment on column replay_recordings.packed_at is
  'When the chunks were packed into the object and their rows deleted (0269). Set with object_path NULL '
  'when the pack found chunk_count > 0 and no rows left to pack: nothing to play, nothing to read again.';

create index if not exists idx_replay_recordings_last_at on replay_recordings (last_at);
create index if not exists idx_replay_recordings_unpacked on replay_recordings (last_at) where packed_at is null;

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'storage' and table_name = 'buckets'
  ) then
    insert into storage.buckets (id, name, public)
    values ('replays', 'replays', false)
    on conflict (id) do update set public = false;
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select on table public.replay_chunks to cvl_local_ro;
    grant select (workspace_id, session_id, started_at, last_at, truncated, chunk_count, object_path, packed_at),
          update (object_path, packed_at)
       on table public.replay_recordings to cvl_local_ro;
  end if;
end $$;

do $$
begin
  if to_regclass('partman.part_config') is not null then
    update partman.part_config set retention = '24 months' where parent_table = 'public.events_v2';
  end if;
end $$;

create table if not exists events_archive (
  partition    text primary key check (partition ~ '^events_v2_p[0-9]{6}01$'),
  lower_bound  date not null,
  upper_bound  date not null,
  rows         bigint not null check (rows >= 0),
  bytes        bigint not null check (bytes >= 0),
  objects      jsonb not null default '[]'::jsonb check (jsonb_typeof(objects) = 'array'),
  archived_at  timestamptz not null default now(),
  restored_at  timestamptz
);
comment on table events_archive is
  'Events partitions moved to Storage by the events-archive job (0269): one gzip JSONL object per day, listed in objects. '
  'A row with restored_at set is back in Postgres, and stays there for RESTORE_HOLD_DAYS.';
alter table events_archive enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table events_archive from public, anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select, insert, update on table events_archive to cvl_local_ro;
  end if;
end $$;

create or replace function public.cvl_events_partition_drop(p_partition text, p_min_age interval)
returns boolean
language plpgsql
strict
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
  if p_min_age is null then
    raise exception 'a minimum age is required; nothing is dropped without one';
  end if;
  if p_min_age < interval '3 months' then
    raise exception 'a partition younger than three months is never dropped (asked: %)', p_min_age;
  end if;
  lo := to_date(substr(p_partition, 12, 8), 'YYYYMMDD');
  hi := (lo + interval '1 month')::date;
  if hi > (now() - p_min_age)::date then
    raise exception 'partition % ends %, inside the hot window', p_partition, hi;
  end if;
  if to_regclass('public.' || p_partition) is null then
    return false;
  end if;
  select exists (select 1 from pg_catalog.pg_inherits
                  where inhrelid = ('public.' || p_partition)::regclass
                    and inhparent = 'public.events_v2'::regclass) into attached;
  if attached then
    execute format('alter table public.events_v2 detach partition public.%I', p_partition);
  end if;
  execute format('drop table public.%I', p_partition);
  return true;
end
$$;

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
    execute format('alter table public.events_v2 attach partition public.%I for values from (%L) to (%L)', p_partition, lo, hi);
  else
    execute format('create table public.%I partition of public.events_v2 for values from (%L) to (%L)', p_partition, lo, hi);
  end if;
  perform public.lock_events_v2_partitions();
  return true;
end
$$;

do $$
begin
  revoke all on function public.cvl_events_partition_drop(text, interval) from public;
  revoke all on function public.cvl_events_partition_attach(text) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.cvl_events_partition_drop(text, interval) from anon, authenticated;
    revoke all on function public.cvl_events_partition_attach(text) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function public.cvl_events_partition_drop(text, interval) from service_role;
    revoke all on function public.cvl_events_partition_attach(text) from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant execute on function public.cvl_events_partition_drop(text, interval) to cvl_local_ro;
    grant execute on function public.cvl_events_partition_attach(text) to cvl_local_ro;
  end if;
end $$;

alter table billing_accounts add column if not exists delete_after timestamptz;
comment on column billing_accounts.delete_after is
  'Set when the quiet-account notice was sent (spec §8.4c: zero visits and no sign-in for six months on Free): '
  'the earliest the nightly job may erase the account. NULL = not scheduled. Cleared by activity.';

alter table lifecycle_email_log drop constraint if exists lifecycle_email_log_kind_check;
alter table lifecycle_email_log add constraint lifecycle_email_log_kind_check check (kind in (
  'tag_sending', 'nothing_arrived', 'credits_low', 'credits_spent',
  'plan_started', 'plan_changed', 'plan_cancelled', 'payment_failed',
  'quiet_account'));

create or replace function public.cvl_quiet_free_accounts(p_since interval)
returns table (account_id uuid, workspace_id uuid, workspace_name text, created_at timestamptz, delete_after timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, first_site.id, first_site.name, a.created_at, a.delete_after
    from public.billing_accounts a
    join lateral (
      select w.id, w.name, w.created_at from public.workspaces w
       where w.billing_account_id = a.id
       order by w.created_at asc
       limit 1
    ) first_site on true
   where (a.plan is null or a.plan = 'free')
     and a.stripe_subscription_id is null
     and least(a.created_at, first_site.created_at) < now() - p_since
     and not exists (
       select 1 from public.sessions s
         join public.workspaces ws on ws.id = s.workspace_id
        where ws.billing_account_id = a.id and s.started_at >= now() - p_since)
     and not exists (
       select 1 from public.workspace_members m
         join public.workspaces ws on ws.id = m.workspace_id
         join auth.users u on u.id = m.user_id
        where ws.billing_account_id = a.id and u.last_sign_in_at >= now() - p_since)
   order by a.created_at asc
$$;

do $$
begin
  revoke all on function public.cvl_quiet_free_accounts(interval) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.cvl_quiet_free_accounts(interval) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function public.cvl_quiet_free_accounts(interval) from service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant execute on function public.cvl_quiet_free_accounts(interval) to cvl_local_ro;
    grant select (id, delete_after), update (delete_after) on table public.billing_accounts to cvl_local_ro;
  end if;
end $$;
