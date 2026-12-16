alter table seo_audit_runs alter column pages drop not null;

comment on column seo_audit_runs.pages is 'S50: the crawl''s rows as one jsonb array for runs stored before S50 and for claimed free scans; NULL on a done crawler run stored from S50 on, whose rows the room reads from the crawler a page at a time.';
