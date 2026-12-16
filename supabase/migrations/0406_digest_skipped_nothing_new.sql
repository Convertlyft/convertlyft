set lock_timeout = '3s';
set statement_timeout = '30s';

alter table digest_email_log drop constraint if exists digest_email_log_status_check;
alter table digest_email_log add constraint digest_email_log_status_check
  check (status in ('sent', 'failed', 'skipped_no_members', 'skipped_no_recipients', 'skipped_unmailable', 'skipped_nothing_new'));
