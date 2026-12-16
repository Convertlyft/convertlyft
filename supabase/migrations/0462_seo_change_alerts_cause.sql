alter table seo_change_alerts add column if not exists cause text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_change_alerts_cause_check') then
    alter table seo_change_alerts add constraint seo_change_alerts_cause_check
      check (cause is null or cause in ('site', 'checker', 'unverified'));
  end if;
end $$;
