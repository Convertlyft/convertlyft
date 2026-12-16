set lock_timeout = '3s';
set statement_timeout = '30s';

alter table seo_briefs add column if not exists notify_email_requested_by uuid[] not null default '{}';

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (notify_email_requested_by), update (notify_email_requested_by) on table public.seo_briefs to cvl_eraser;
  end if;
end $$;
