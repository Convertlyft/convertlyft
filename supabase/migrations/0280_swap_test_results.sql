alter table swap_experiments add column if not exists min_effect numeric not null default 0.1;
alter table swap_experiments add column if not exists error_limit numeric not null default 0.5;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'swap_experiments_min_effect_check') then
    alter table swap_experiments add constraint swap_experiments_min_effect_check
      check (min_effect > 0 and min_effect <= 1);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'swap_experiments_error_limit_check') then
    alter table swap_experiments add constraint swap_experiments_error_limit_check
      check (error_limit > 0);
  end if;
end $$;

alter table swap_experiments drop constraint if exists swap_experiments_stop_reason_check;
alter table swap_experiments add constraint swap_experiments_stop_reason_check
  check (stop_reason is null or stop_reason in
    ('srm', 'completion_drop', 'not_decidable', 'awaiting_read', 'read_ship_a', 'read_keep_b',
     'guardrail_harm', 'guardrail_errors'));

comment on column swap_experiments.min_effect is
  'G5: the smallest relative improvement the owner said is worth acting on (0.1 = 10%). Ship is gated on it.';
comment on column swap_experiments.error_limit is
  'G6: relative rise in the error rate on a version, over the original, that reverts it automatically (0.5 = 50%).';
