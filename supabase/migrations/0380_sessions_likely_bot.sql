set lock_timeout = '5s';
alter table sessions add column if not exists likely_bot boolean not null default false;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (likely_bot) on table public.sessions to cvl_eraser;
  end if;
end $$;
