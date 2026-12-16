grant insert on table public.replay_recordings to cvl_ingest;
grant select (workspace_id, session_id, started_at, last_at, chunk_count, upload_count, page_seqs, format),
      update (last_at, chunk_count, upload_count, page_seqs, packed_at) on table public.replay_recordings to cvl_ingest;
grant insert on table public.replay_blobs to cvl_ingest;
grant select (workspace_id, hash, last_ref_at), update (last_ref_at) on table public.replay_blobs to cvl_ingest;
