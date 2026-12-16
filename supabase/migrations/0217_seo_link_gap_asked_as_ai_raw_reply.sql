alter table seo_link_gap_pulls add column if not exists asked_as text;

alter table seo_ai_mention_pulls add column if not exists raw_reply jsonb;
