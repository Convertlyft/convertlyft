alter table content_drafts add column if not exists proposal_id uuid references proposals (id) on delete set null;

alter table content_drafts add column if not exists title_options jsonb;
