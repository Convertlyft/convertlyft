alter table api_tokens drop constraint if exists api_tokens_demo_no_write_scope;

alter table api_tokens add constraint api_tokens_demo_no_write_scope
  check (
    not is_demo
    or (
      array_to_string(scopes, ',') not like '%:write%'
      and not ('operator:run' = any (scopes))
    )
  );
