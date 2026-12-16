alter table scan_report_emails add column if not exists page text not null default '/seo-audit';

alter table scan_report_emails drop constraint if exists scan_report_emails_page_check;
alter table scan_report_emails add constraint scan_report_emails_page_check
  check (page in ('/seo-audit', '/agent-readiness', '/webmcp'));
