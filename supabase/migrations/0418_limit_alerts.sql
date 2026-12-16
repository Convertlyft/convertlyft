set lock_timeout = '3s';
set statement_timeout = '30s';

alter table notifications drop constraint if exists notifications_kind_check;
alter table notifications add constraint notifications_kind_check
  check (kind in ('brief', 'crawl', 'rank', 'backlinks', 'broken_findings', 'funnel', 'limit'));
