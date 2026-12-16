alter table ask_turns add column if not exists asked jsonb;

comment on column ask_turns.asked is
  'The one question this turn put to the owner (question, raw option labels, '
  'answer, answered_at). NULL means the turn asked nothing, or predates this column.';
