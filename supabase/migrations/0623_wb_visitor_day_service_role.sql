set lock_timeout = '3s';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on routine
      public.wb_visitor_day_check_day(uuid, date),
      public.wb_visitor_day_claim(uuid, date, date, int),
      public.wb_visitor_day_detector_check(timestamptz),
      public.wb_visitor_day_fix(uuid, text, date, date, uuid[]),
      public.wb_visitor_day_lookups(uuid, date[], uuid[]),
      public.wb_visitor_day_marked(uuid, date, bigint),
      public.wb_visitor_day_off(),
      public.wb_visitor_day_on(),
      public.wb_visitor_day_open(uuid, text, timestamptz),
      public.wb_visitor_day_run(text, timestamptz, jsonb, int, int, int),
      public.wb_visitor_day_span(date, text)
    from service_role;
  end if;
end $$;

reset lock_timeout;
