update workspaces
set secret_key = 'sk_' || encode(sha256(secret_key::bytea), 'hex')
where secret_key !~ '^sk_[0-9a-f]{64}$';

comment on column workspaces.secret_key is
  'sk_ + sha256(key) in hex. The plaintext is shown once, at creation or at rotation, and is not recoverable from here.';
