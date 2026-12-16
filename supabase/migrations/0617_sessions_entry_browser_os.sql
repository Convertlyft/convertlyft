set local lock_timeout = '3s';

alter table public.sessions add column if not exists entry_browser text;
alter table public.sessions add column if not exists entry_os text;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.sessions'::regclass and conname = 'sessions_entry_browser_family') then
    alter table public.sessions add constraint sessions_entry_browser_family check (entry_browser in ('chrome', 'safari', 'edge', 'firefox', 'opera', 'ios_webview', 'other')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.sessions'::regclass and conname = 'sessions_entry_os_family') then
    alter table public.sessions add constraint sessions_entry_os_family check (entry_os in ('windows', 'macos', 'ios', 'android', 'linux', 'other')) not valid;
  end if;
end $$;

grant select (entry_browser, entry_os), update (entry_browser, entry_os) on table public.sessions to cvl_ingest;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (entry_browser, entry_os) on table public.sessions to cvl_eraser;
  end if;
end $$;
