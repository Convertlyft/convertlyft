create table if not exists seo_ai_policy_ack (
  workspace_id uuid primary key references workspaces(id) on delete cascade,
  robots_fingerprint text not null,
  acknowledged_at timestamptz not null default now(),
  acknowledged_by uuid
);

comment on table seo_ai_policy_ack is
  'S15. The owner confirmed the AI access policy for one specific robots.txt. A different '
  'fingerprint reopens the question, and the tile says why it came back.';
