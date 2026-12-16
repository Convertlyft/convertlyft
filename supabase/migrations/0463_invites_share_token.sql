set lock_timeout = '5s';
alter table invites add column if not exists share_token_hash text;
create unique index if not exists invites_share_token_hash_key on invites (share_token_hash) where share_token_hash is not null;
comment on column invites.share_token_hash is
  'SHA-256 of the inviter''s copyable link token (CVL-462). Not mailbox proof: a join with it verifies the address first.';
