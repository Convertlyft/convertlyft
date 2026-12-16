set lock_timeout = '3s';
set statement_timeout = '30s';

create table if not exists notice_sends (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces (id) on delete cascade,
  kind         text not null check (kind in ('urgent', 'back_to_normal', 'ready_for_you')),
  subject      text not null check (length(subject) between 1 and 200),
  sent_at      timestamptz not null default now(),
  unique (workspace_id, kind, subject)
);
create index if not exists notice_sends_cap_idx on notice_sends (workspace_id, kind, sent_at desc);
alter table notice_sends enable row level security;

alter table email_log add column if not exists category text
  check (category is null or category in ('weekly_report', 'urgent_alerts', 'ready_for_you', 'daily_brief', 'getting_started', 'account'));

create or replace function email_member_last_active(p_workspace_id uuid)
returns table (user_id uuid, email text, last_active timestamptz)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  select m.user_id, u.email::text,
         greatest(u.last_sign_in_at,
                  (select max(greatest(s.updated_at, s.refreshed_at::timestamptz)) from auth.sessions s where s.user_id = m.user_id))
    from workspace_members m
    join auth.users u on u.id = m.user_id
   where m.workspace_id = p_workspace_id and m.user_id is not null and m.removed_at is null
     and u.email is not null and u.email <> '';
end $$;

revoke all on function email_member_last_active(uuid) from public;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.email_member_last_active(uuid) from anon, authenticated;
    revoke all on table public.notice_sends from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select, insert, delete on table public.notice_sends to cvl_cron;
    grant execute on function public.email_member_last_active(uuid) to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (workspace_id), delete on table public.notice_sends to cvl_eraser;
  end if;
end $$;
