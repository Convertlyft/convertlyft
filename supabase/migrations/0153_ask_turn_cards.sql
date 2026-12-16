alter table ask_turns add column if not exists applied jsonb;
alter table ask_turns add column if not exists proposals jsonb;

comment on column ask_turns.applied is
  'The applied frames this turn painted — what its writes changed. NULL predates the column.';
comment on column ask_turns.proposals is
  'The approval cards this turn offered, as offered. Rendered as expired on reopen. NULL predates the column.';
