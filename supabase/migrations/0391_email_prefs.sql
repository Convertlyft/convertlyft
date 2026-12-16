set lock_timeout = '3s';
set statement_timeout = '60s';

create table if not exists email_prefs (
  workspace_id uuid not null references workspaces (id) on delete cascade,
  user_id      uuid not null,
  category     text not null check (category in ('weekly_report', 'urgent_alerts', 'ready_for_you', 'daily_brief', 'getting_started')),
  enabled      boolean not null,
  updated_at   timestamptz not null default now(),
  source       text not null default 'switch' check (source in ('carried', 'switch')),
  primary key (workspace_id, user_id, category)
);
alter table email_prefs enable row level security;

create or replace function email_prefs_carry_over(p_before timestamptz)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare n integer := 0; k integer;
begin
  delete from email_prefs where source = 'carried';

  insert into email_prefs (workspace_id, user_id, category, enabled, source)
  select m.workspace_id, m.user_id, 'daily_brief', true, 'carried'
    from workspace_members m
    left join digest_email_prefs p on p.workspace_id = m.workspace_id and p.user_id = m.user_id
   where m.user_id is not null and m.removed_at is null and m.created_at < p_before
     and (p.unsubscribed_at is null or p.unsubscribed_at >= p_before)
  on conflict do nothing;
  get diagnostics k = row_count; n := n + k;

  insert into email_prefs (workspace_id, user_id, category, enabled, source)
  select p.workspace_id, p.user_id, c.category, false, 'carried'
    from digest_email_prefs p
   cross join (values ('weekly_report'), ('urgent_alerts'), ('ready_for_you'), ('daily_brief'), ('getting_started')) c(category)
   where p.unsubscribed_at is not null and p.unsubscribed_at < p_before
  on conflict do nothing;
  get diagnostics k = row_count; n := n + k;
  return n;
end $$;

revoke all on function email_prefs_carry_over(timestamptz) from public;

select email_prefs_carry_over(now()) where not exists (select 1 from email_prefs);

create or replace function email_recipients(p_workspace_id uuid, p_category text)
returns table (user_id uuid, email text)
language sql
security definer
set search_path = public, pg_temp
as $$
  select m.user_id, u.email
  from workspace_members m
  join auth.users u on u.id = m.user_id
  left join email_prefs e
    on e.workspace_id = m.workspace_id and e.user_id = m.user_id and e.category = p_category
  where m.workspace_id = p_workspace_id
    and m.user_id is not null
    and m.removed_at is null
    and u.email is not null and u.email <> ''
    and coalesce(e.enabled, p_category <> 'daily_brief')
  order by u.email asc;
$$;

revoke all on function email_recipients(uuid, text) from public;

create or replace function email_members(p_workspace_id uuid)
returns table (user_id uuid, email text)
language sql
security definer
set search_path = public, pg_temp
as $$
  select m.user_id, u.email
  from workspace_members m
  join auth.users u on u.id = m.user_id
  where m.workspace_id = p_workspace_id
    and m.user_id is not null
    and m.removed_at is null
    and u.email is not null and u.email <> ''
  order by u.email asc;
$$;

revoke all on function email_members(uuid) from public;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.email_prefs from anon, authenticated;
    revoke all on function public.email_recipients(uuid, text) from anon, authenticated;
    revoke all on function public.email_members(uuid) from anon, authenticated;
    revoke all on function public.email_prefs_carry_over(timestamptz) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant select on table public.email_prefs to cvl_cron;
    grant execute on function public.email_recipients(uuid, text) to cvl_cron;
    grant execute on function public.email_members(uuid) to cvl_cron;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.email_prefs to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (user_id, workspace_id), delete on table public.email_prefs to cvl_eraser;
  end if;
end $$;
