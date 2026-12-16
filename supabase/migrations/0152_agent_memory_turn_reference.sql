alter table agent_memory add column if not exists turn_id uuid;
alter table agent_memory add column if not exists citation_key text;

alter table agent_memory drop constraint if exists agent_memory_finding_needs_receipt;
alter table agent_memory drop constraint if exists agent_memory_finding_needs_evidence;
alter table agent_memory add constraint agent_memory_finding_needs_evidence
  check (
    kind <> 'finding'
    or receipt_id is not null
    or (turn_id is not null and citation_key is not null)
  );

comment on column agent_memory.turn_id is
  'The Ask turn whose reading proved this row, resolved against ask_turns for the same '
  'workspace at read time. NULL for a row that cites a receipt instead, or needs no evidence.';
comment on column agent_memory.citation_key is
  'The citation id within that turn (e.g. install.installed). Meaningful only with turn_id.';
