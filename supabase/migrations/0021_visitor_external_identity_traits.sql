alter table visitors add column external_id text;
alter table visitors add column traits jsonb;
create unique index visitors_workspace_external_id_uq
  on visitors (workspace_id, external_id) where external_id is not null;
