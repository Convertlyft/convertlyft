alter table ask_turns add column if not exists parts jsonb;
alter table ask_turns add column if not exists steps jsonb;
alter table ask_turns add column if not exists related jsonb;
alter table ask_turns add column if not exists feedback smallint;
alter table ask_turns add column if not exists share_token text unique
  check (share_token is null or share_token ~ '^[A-Za-z0-9]{12}$');

comment on column ask_turns.parts is
  'The answer with each citation anchored in place; s is the server-rendered value. NULL = written before the column existed; the reader falls back to answer.';
comment on column ask_turns.steps is
  'What ran while the answer was written, in order, as the page showed it. NULL = not recorded.';
comment on column ask_turns.related is
  'Up to three first-person follow-up lines the model suggested. Never part of the answer.';
comment on column ask_turns.feedback is
  'A thumb on the answer: 1 up, -1 down, NULL none.';
comment on column ask_turns.share_token is
  'Public handle for convertlyft.example/s/<token>; twelve base62 characters, unique. NULL = not shared.';
