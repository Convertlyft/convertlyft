create unique index if not exists idx_visitors_email
  on visitors (workspace_id, identified_email)
  where identified_email is not null;
