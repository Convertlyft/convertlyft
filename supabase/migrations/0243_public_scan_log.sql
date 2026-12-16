create table if not exists public_scan_log (
  id          bigint generated always as identity primary key,
  scan_id     text not null,
  source      text not null check (source in ('mcp')),
  tool        text not null,
  target      text,
  cached      boolean not null default false,
  created_at  timestamptz not null default now()
);

create index if not exists public_scan_log_scan_id_idx on public_scan_log (scan_id);

alter table public_scan_log enable row level security;
do $$
begin
  revoke all on public_scan_log from anon, authenticated;
exception when undefined_object then
  null;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_local_ro') then
    grant select on table public.public_scan_log to cvl_local_ro;
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_dashboard') then
    grant select, insert, update, delete on table public.public_scan_log to cvl_dashboard;
  end if;
end $$;

comment on table public_scan_log is
  'Agent Surface S5: free scans started from the MCP door (source=mcp), so the S35 wall test can leave them out. No caller address is stored.';
