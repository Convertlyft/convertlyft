set local lock_timeout = '2s';
set local statement_timeout = '30s';

alter table public.replay_recordings add column if not exists page_seqs jsonb not null default '{}'::jsonb;
comment on column public.replay_recordings.page_seqs is
  'CVL-518 (0530): each page''s highest upload sequence counted, keyed by rec-ingest.ts pageKey; a retry at or below it is stored, not counted.';

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'cvl_eraser') then
    grant select (page_seqs) on table public.replay_recordings to cvl_eraser;
  end if;
end $$;
