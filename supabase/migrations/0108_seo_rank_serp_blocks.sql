alter table seo_rank_intents
  add column if not exists serp_item_types text[];

comment on column seo_rank_intents.serp_item_types is
  'Distinct SERP block types on the result page this row was read from, as the provider named them (organic, local_pack, people_also_ask, …). NULL = not recorded for this row, never "none present".';
