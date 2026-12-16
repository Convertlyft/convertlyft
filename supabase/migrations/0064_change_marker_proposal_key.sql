alter table change_markers
  add column if not exists proposal_id uuid references proposals (id) on delete set null;

create unique index if not exists idx_change_markers_proposal
  on change_markers (workspace_id, proposal_id) where proposal_id is not null;
