alter table ask_turns add column if not exists cannot_measure jsonb;

comment on column ask_turns.cannot_measure is
  'Coverage limits as they stood when this turn was written — the sentences '
  'shown in place of a figure that could not be measured. NULL means the turn '
  'predates this column, not that it had none.';
