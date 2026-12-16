alter table replay_recordings add column if not exists upload_count integer not null default 0;

comment on column replay_recordings.upload_count is
  'rec1 only: uploads stored for this recording; the /rec.js lane refuses past its cap (0301, audit N1).';
