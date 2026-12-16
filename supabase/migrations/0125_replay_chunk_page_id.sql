alter table replay_chunks add column page_id text not null default '';

alter table replay_chunks drop constraint replay_chunks_pkey;
alter table replay_chunks add primary key (workspace_id, session_id, page_id, seq);
