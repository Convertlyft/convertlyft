alter table api_audit add column if not exists consumer text
  check (consumer in ('plugin', 'skills', 'direct', 'anonymous'));
