alter table seo_audit_runs add column if not exists requested_by text not null default 'auto';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_audit_runs_requested_by_check') then
    alter table seo_audit_runs add constraint seo_audit_runs_requested_by_check check (requested_by in ('auto', 'user')) not valid;
  end if;
end $$;

alter table seo_audit_runs validate constraint seo_audit_runs_requested_by_check;
