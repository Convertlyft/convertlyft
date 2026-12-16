alter table seo_flow_runs add column if not exists lease_until timestamptz;

comment on column seo_flow_runs.lease_until is
  'D6 (0293): until when the tick that claimed this run holds it. Null when no tick holds it; a past value is a crashed tick''s, free to take over.';
