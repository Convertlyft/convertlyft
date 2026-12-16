alter table event_meaning_scans add column if not exists failed_at timestamptz;
alter table event_meaning_scans alter column scanned_at drop not null;
