set lock_timeout = '5s';
alter table sessions add column if not exists country text;
alter table sessions add column if not exists city text;
alter table rollup_session_hour add column if not exists country text;

drop index if exists rollup_session_hour_key;
create unique index if not exists rollup_session_hour_key on rollup_session_hour
  (workspace_id, grain, hour, entry_channel, ai_tag, device, has_click, utm_source, utm_campaign, path, country) nulls not distinct;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (country, city) on table public.sessions to cvl_eraser;
  end if;
end $$;
