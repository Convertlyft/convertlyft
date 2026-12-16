alter table api_tokens add column if not exists flagged_at     timestamptz;
alter table api_tokens add column if not exists flagged_by     uuid references auth.users(id) on delete set null;
alter table api_tokens add column if not exists flagged_reason text;

comment on column api_tokens.flagged_at is
  'When a member first reported this credential as suspicious. Read by nobody in the verification path: a flagged token still works until an owner revokes it.';
comment on column api_tokens.flagged_by is
  'The account that raised the flag. Null once that account is deleted -- the warning outlives the person who left it.';
comment on column api_tokens.flagged_reason is
  'What they saw, in their own words. Bounded in api-tokens.ts (FLAG_REASON_MAX), untrusted browser input into an unbounded text column.';

create index if not exists api_tokens_flagged_idx
  on api_tokens (workspace_id) where flagged_at is not null;
