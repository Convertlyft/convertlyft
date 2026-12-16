alter table swap_experiments add column if not exists plan_doc text;
alter table swap_experiments add column if not exists target_per_arm integer;
alter table swap_experiments add column if not exists stop_reason text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'swap_experiments_target_per_arm_check') then
    alter table swap_experiments add constraint swap_experiments_target_per_arm_check
      check (target_per_arm is null or target_per_arm > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'swap_experiments_stop_reason_check') then
    alter table swap_experiments add constraint swap_experiments_stop_reason_check
      check (stop_reason is null or stop_reason in
        ('srm', 'completion_drop', 'not_decidable', 'awaiting_read', 'read_ship_a', 'read_keep_b'));
  end if;
end $$;

comment on column swap_experiments.plan_doc is
  'The pre-registration this experiment is bound to (a repo path). Set = fixed horizon: read once by its own job; every other reader shows counts, never a winner.';
comment on column swap_experiments.target_per_arm is
  'N per arm, sized once after 14 days running from the pooled rate (samplePerArm). Never re-sized.';
comment on column swap_experiments.stop_reason is
  'Why it stopped: srm | completion_drop (harm) | not_decidable | awaiting_read (enrolment closed, last cohort maturing) | read_ship_a | read_keep_b.';
