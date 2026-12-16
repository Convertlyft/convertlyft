alter table public.sessions add column if not exists had_exception boolean not null default false;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (had_exception) on table public.sessions to cvl_eraser;
  end if;
end $$;
