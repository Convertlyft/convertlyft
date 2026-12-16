do $$
begin
  if exists (select 1 from pg_constraint where conname = 'seo_audit_runs_source_check') then
    alter table seo_audit_runs drop constraint seo_audit_runs_source_check;
  end if;
  alter table seo_audit_runs add constraint seo_audit_runs_source_check
    check (source in ('app', 'free-scan', 'list'));
end $$;
