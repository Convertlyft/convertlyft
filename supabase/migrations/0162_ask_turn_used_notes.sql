alter table ask_turns add column if not exists used_notes jsonb;

comment on column ask_turns.used_notes is
  'The ids of the memory rows this turn drew on (D17), as {"notes":[...],"findings":[...]}. '
  'The page renders the "Used N notes" receipt from this instead of the answer quoting them. '
  'NULL means the turn predates the column, not that it used nothing.';
