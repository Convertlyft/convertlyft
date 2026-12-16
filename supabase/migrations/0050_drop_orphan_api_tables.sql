drop table if exists api_usage;
drop table if exists api_audit;

comment on column api_tokens.secret_hash is
  'sha256 of the token secret, hex. The plaintext is returned exactly once, by the call that mints the token, and is not recoverable from here.';
