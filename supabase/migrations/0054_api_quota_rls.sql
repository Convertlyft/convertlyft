comment on column api_quota.credential is
  'Audit/quota identity from Principal.credential — pat:<token_id> / sk:<workspace_id> / session:<user_id>. Never a credential value.';
comment on column api_quota.scope is
  'The dimension the ceiling applies to: '''' credential-wide, ws:<uuid>, ip:<addr>, or demo.';

alter table api_quota enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on api_quota from anon, authenticated;
  end if;
end $$;
