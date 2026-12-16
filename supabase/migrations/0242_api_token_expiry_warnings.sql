create table if not exists api_token_expiry_warnings (
  token_id     uuid not null references api_tokens (id) on delete cascade,
  warning      text not null check (warning in ('14d', '1d')),
  claimed_at   timestamptz not null default now(),
  outcome      text check (outcome in ('sent', 'rejected')),
  provider_id  text,
  last_error   text,
  primary key (token_id, warning)
);

alter table api_token_expiry_warnings enable row level security;
do $$
begin
  revoke all on api_token_expiry_warnings from anon, authenticated;
exception when undefined_object then
  null;
end $$;

create or replace function token_expiry_warnings_due(p_now timestamptz)
returns table (
  token_id uuid, token_name text, expires_at timestamptz,
  workspace_name text, site_url text, email text, warning text
)
language sql
security definer
set search_path = public, pg_temp
as $$
  with live as (
    select t.*,
           case when t.expires_at <= p_now + interval '1 day' then '1d' else '14d' end as due
      from api_tokens t
     where t.revoked_at is null
       and not t.is_demo
       and t.expires_at > p_now
       and t.expires_at <= p_now + interval '14 days'
  )
  select l.id, l.name, l.expires_at, w.name, w.site_url, u.email, l.due
    from live l
    join workspaces w on w.id = l.workspace_id
    join auth.users u on u.id = l.created_by
    join workspace_members m
      on m.workspace_id = l.workspace_id and m.user_id = l.created_by and m.removed_at is null
   where u.email is not null and u.email <> ''
     and l.created_at <= l.expires_at - (case l.due when '1d' then interval '1 day' else interval '14 days' end)
     and not exists (
       select 1 from api_token_expiry_warnings s where s.token_id = l.id and s.warning = l.due)
     and not exists (
       select 1 from api_tokens n
        where n.workspace_id = l.workspace_id and n.created_by = l.created_by and n.name = l.name
          and n.id <> l.id and n.revoked_at is null and n.expires_at > l.expires_at)
   order by l.expires_at
   limit 500;
$$;

revoke all on function token_expiry_warnings_due(timestamptz) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function token_expiry_warnings_due(timestamptz) from anon, authenticated;
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select, insert, update, delete on table public.api_token_expiry_warnings to cvl_local_ro;
    grant execute on function public.token_expiry_warnings_due(timestamptz) to cvl_local_ro;
  end if;
end $$;

comment on table api_token_expiry_warnings is
  'Agent Surface S4: which expiry warning (14d / 1d) was sent for each api token, so none is sent twice. No address is stored.';
