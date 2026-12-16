alter table swap_experiments drop constraint if exists swap_experiments_stop_reason_check;
alter table swap_experiments add constraint swap_experiments_stop_reason_check
  check (stop_reason is null or stop_reason in
    ('srm', 'completion_drop', 'not_decidable', 'awaiting_read', 'read_ship_a', 'read_keep_b',
     'guardrail_harm', 'guardrail_errors', 'superseded'));

update swap_experiments
   set status = 'stopped', stopped_at = now(), stop_reason = 'superseded', updated_at = now()
 where id = 'a5196745-8a4b-4536-9ef7-f55b62ba8d95' and status = 'draft';
