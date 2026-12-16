set lock_timeout = '3s';
set statement_timeout = '60s';
alter table operator_runs drop constraint if exists operator_runs_status_check;
alter table operator_runs add constraint operator_runs_status_check
  check (status in ('scheduled', 'running', 'published', 'failed_fidelity',
                    'failed', 'halted_budget', 'aborted_script', 'missed', 'skipped'));
