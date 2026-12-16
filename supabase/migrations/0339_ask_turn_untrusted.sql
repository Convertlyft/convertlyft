alter table ask_turns add column if not exists untrusted boolean;

comment on column ask_turns.untrusted is
  'SEC-02: this turn read text a stranger wrote, or followed a turn that did. NULL predates the column.';
