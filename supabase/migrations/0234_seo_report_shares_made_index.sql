create index if not exists idx_seo_report_shares_ws_made
  on seo_report_shares (workspace_id, created_at desc, id desc);
