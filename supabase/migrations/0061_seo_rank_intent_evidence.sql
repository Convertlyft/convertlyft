alter table seo_rank_intents add column if not exists refused_status_code integer;
alter table seo_rank_intents add column if not exists target_domain text;
