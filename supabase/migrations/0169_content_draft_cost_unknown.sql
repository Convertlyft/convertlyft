alter table content_drafts alter column cost_usd drop not null;

alter table content_drafts add column if not exists source_refs jsonb;
