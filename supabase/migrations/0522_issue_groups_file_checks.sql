set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table issue_groups add column if not exists file_checks smallint not null default 0;
alter table issue_groups add column if not exists file_checked_at timestamptz;
