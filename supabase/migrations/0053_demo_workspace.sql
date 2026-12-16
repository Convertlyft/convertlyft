alter table api_tokens add column is_demo boolean not null default false;

alter table api_tokens add constraint api_tokens_demo_no_write_scope
  check (not is_demo or not (scopes && array['changes:write', 'proposals:write', 'operator:run']::text[]));
