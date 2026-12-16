alter table job_runs enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on job_runs from anon, authenticated;
  end if;
end $$;
