set lock_timeout = '3s';
set statement_timeout = '30s';

create table if not exists public.reoffer_offered (
  billing_account_id uuid not null references public.billing_accounts(id) on delete cascade,
  day                date not null,
  offered_at         timestamptz not null default now(),
  primary key (billing_account_id, day)
);
alter table public.reoffer_offered enable row level security;
revoke all on table public.reoffer_offered from public;

create or replace function admin_private.rank_cost_by_depth(p_from timestamptz, p_to timestamptz)
returns table (workspace_id uuid, depth integer, vendor_usd numeric, estimated_usd numeric, calls bigint, unpriced_calls bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  return query
    select v.workspace_id, (v.meta->>'depth')::int,
           coalesce(sum(v.cost_usd) filter (where v.cost_source = 'vendor'), 0),
           coalesce(sum(v.cost_usd) filter (where v.cost_source = 'estimated'), 0),
           count(*), count(*) filter (where v.cost_usd is null)
      from public.vendor_calls v
     where v.created_at >= p_from and v.created_at < p_to
       and v.action_kind = 'rank-check' and v.meta ? 'depth' and (v.meta->>'depth') ~ '^[0-9]+$'
     group by 1, 2;
end $$;
revoke all on function admin_private.rank_cost_by_depth(timestamptz, timestamptz) from public;

do $g$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.reoffer_offered from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select on table public.reoffer_offered to cvl_admin;
    grant execute on function admin_private.rank_cost_by_depth(timestamptz, timestamptz) to cvl_admin;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.reoffer_offered to cvl_dashboard;
  end if;
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (billing_account_id) on table public.reoffer_offered to cvl_eraser;
  end if;
end $g$;
