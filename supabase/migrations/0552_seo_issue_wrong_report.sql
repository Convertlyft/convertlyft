set local lock_timeout = '3s';
set local statement_timeout = '60s';

alter table seo_issue_on_purpose add column if not exists wrong_report jsonb
  check (wrong_report is null or jsonb_typeof(wrong_report) = 'object');
