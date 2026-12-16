set lock_timeout = '3s';
set statement_timeout = '30s';

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_admin') then
    grant select (workspace_id, kind, outcome, claimed_at) on table public.lifecycle_email_log to cvl_admin;
    grant select (workspace_id, applied, received_at) on table public.stripe_events to cvl_admin;
    grant select (account_id, month, visits) on table public.account_usage_month to cvl_admin;
  end if;
end $$;
