set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table site_reviews add column if not exists attempts smallint not null default 0;
alter table site_reviews add column if not exists summary jsonb;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant delete on table public.site_reviews to cvl_cron;
  end if;
end $$;
