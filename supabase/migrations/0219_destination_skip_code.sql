alter table destination_deliveries add column if not exists skip_code text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'destination_deliveries_skip_code_check') then
    alter table destination_deliveries add constraint destination_deliveries_skip_code_check
      check (
        skip_code is null
        or (outcome = 'skipped' and skip_code in (
          'switched_off', 'plan', 'set_aside', 'in_hand', 'not_happening', 'setting', 'already_sent', 'daily_limit'
        ))
      );
  end if;
end $$;
