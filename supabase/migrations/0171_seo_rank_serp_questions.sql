alter table seo_rank_intents
  add column if not exists serp_questions text[];

comment on column seo_rank_intents.serp_questions is
  'The "people also ask" questions on the result page this row was read from, as the provider returned them. NULL = not recorded for this row, never "none present".';
