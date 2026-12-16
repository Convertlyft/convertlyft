alter table seo_flow_runs drop constraint if exists seo_flow_runs_status_check;
alter table seo_flow_runs add constraint seo_flow_runs_status_check
  check (status in ('queued', 'running', 'done', 'waiting-for-cap', 'failed', 'superseded', 'waiting'));
