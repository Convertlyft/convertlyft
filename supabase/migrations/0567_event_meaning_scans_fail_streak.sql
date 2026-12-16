alter table event_meaning_scans add column if not exists fail_streak int not null default 0;
