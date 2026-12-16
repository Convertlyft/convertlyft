create index if not exists api_receipts_expires_idx
  on api_receipts (expires_at);

comment on index api_receipts_expires_idx is
  'For the expiry sweep. The read path uses api_receipts_workspace_created_idx; a sweep scans by expires_at across all workspaces and cannot use it. Added when the agent doors began writing one receipt per allowed read call.';
