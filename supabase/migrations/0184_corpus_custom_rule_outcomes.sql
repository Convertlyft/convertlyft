alter table corpus.pages add column if not exists extraction_outcomes jsonb;
alter table corpus.searches add column if not exists partial boolean;
