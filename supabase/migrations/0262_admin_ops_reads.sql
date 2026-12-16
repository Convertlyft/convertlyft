
grant select on table platform_errors to cvl_admin;
grant select on table email_log to cvl_admin;
grant select on table api_audit_daily to cvl_admin;

grant select (id, at, credential, workspace_id, surface, operation, scope, status, duration_ms, consumer, client_id)
  on table api_audit to cvl_admin;

grant select (id, workspace_id, status, mode, entry, tools_used, refusal, created_at)
  on table ask_turns to cvl_admin;

grant select (workspace_id, edition, period_end, status, attempted_at)
  on table digest_email_log to cvl_admin;

create or replace function admin_private.mask_email(p text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select case
    when lower(btrim(p)) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
      then left(lower(btrim(p)), 1) || '***@' || left(split_part(lower(btrim(p)), '@', 2), 190)
    else '***'
  end
$$;
revoke all on function admin_private.mask_email(text) from public;

create or replace function admin_private.digest_email_log_masked(p_since timestamptz, p_limit integer)
returns table (workspace_id uuid, edition text, period_end date, recipient_masked text,
               status text, error text, attempted_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select d.workspace_id, d.edition, d.period_end, admin_private.mask_email(d.recipient), d.status,
         left(regexp_replace(d.error, '[^@\s<>"'',;:()]+@[^@\s<>"'',;:()]+', '***@***', 'g'), 500),
         d.attempted_at
    from public.digest_email_log d
   where d.attempted_at >= p_since
   order by d.attempted_at desc
   limit greatest(1, least(coalesce(p_limit, 50), 500))
$$;
revoke all on function admin_private.digest_email_log_masked(timestamptz, integer) from public;

create or replace function admin_private.vendor_call_costs(p_since timestamptz)
returns table (feature text, calls bigint, unpriced bigint, vendor_usd numeric, estimated_usd numeric, first_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  return query
    select v.feature, count(*)::bigint,
           (count(*) filter (where v.cost_usd is null))::bigint,
           coalesce(sum(v.cost_usd) filter (where v.cost_source = 'vendor'), 0)::numeric,
           coalesce(sum(v.cost_usd) filter (where v.cost_source = 'estimated'), 0)::numeric,
           (select min(f.created_at) from public.vendor_calls f)
      from public.vendor_calls v
     where v.created_at >= p_since
     group by v.feature;
end $$;
revoke all on function admin_private.vendor_call_costs(timestamptz) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function admin_private.vendor_call_costs(timestamptz) from anon, authenticated';
    execute 'revoke all on function admin_private.mask_email(text) from anon, authenticated';
    execute 'revoke all on function admin_private.digest_email_log_masked(timestamptz, integer) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function admin_private.vendor_call_costs(timestamptz) from service_role';
    execute 'revoke all on function admin_private.mask_email(text) from service_role';
    execute 'revoke all on function admin_private.digest_email_log_masked(timestamptz, integer) from service_role';
  end if;
end $$;

grant execute on function admin_private.digest_email_log_masked(timestamptz, integer) to cvl_admin;
grant execute on function admin_private.vendor_call_costs(timestamptz) to cvl_admin;
