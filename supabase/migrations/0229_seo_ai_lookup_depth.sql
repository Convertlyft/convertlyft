alter table seo_ai_mention_pulls add column if not exists location_code integer;
alter table seo_ai_mention_pulls add column if not exists language_code text;
alter table seo_ai_mention_pulls add column if not exists rivals jsonb;
alter table seo_ai_mention_pulls add column if not exists lookup jsonb;

alter table seo_ai_mentions add column if not exists ai_search_volume bigint;
alter table seo_ai_mentions add column if not exists brands jsonb;

alter table seo_prompt_runs add column if not exists country text;
