create unique index if not exists proposals_one_change_marker_per_key
  on proposals (workspace_id, fix_identity)
  where starts_with(fix_identity, 'change_marker:');
