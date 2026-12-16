set lock_timeout = '3s';
set statement_timeout = '30s';

alter table notice_sends add column if not exists telegram_delivered boolean not null default false;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_cron') then
    grant update (telegram_delivered) on table public.notice_sends to cvl_cron;
    grant select (workspace_id, category, status, sent_at) on table public.email_log to cvl_cron;
  end if;
end $$;
