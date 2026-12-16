alter table ask_turns add column if not exists skills text[];

comment on column ask_turns.skills is
  'Validated skill-pack names loaded for this turn, off the fixed compiled '
  'menu. NULL means the turn predates this column, not that it loaded none — '
  'nothing before 2026-09-13 can be backfilled.';
