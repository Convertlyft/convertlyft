do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'wb_visitor_day_refresh' and username = current_user) then
      perform cron.schedule('wb_visitor_day_refresh', '*/15 * * * *',
        $c$call public.wb_visitor_day_run('tick', p_budget_ms => 60000)$c$);
    end if;
  end if;
end $$;
