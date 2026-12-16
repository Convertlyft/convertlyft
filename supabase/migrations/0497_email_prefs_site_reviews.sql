set local lock_timeout = '3s';
set local statement_timeout = '30s';

alter table email_prefs drop constraint if exists email_prefs_category_check;
alter table email_prefs add constraint email_prefs_category_check
  check (category in ('weekly_report', 'urgent_alerts', 'ready_for_you', 'daily_brief', 'getting_started', 'site_reviews'));

alter table email_log drop constraint if exists email_log_category_check;
alter table email_log add constraint email_log_category_check
  check (category is null or category in ('weekly_report', 'urgent_alerts', 'ready_for_you', 'daily_brief', 'getting_started', 'account', 'site_reviews'));
