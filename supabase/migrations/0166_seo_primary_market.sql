alter table seo_rank_targets
  add column if not exists is_primary boolean not null default false;

alter table seo_rank_targets
  add column if not exists primary_confirmed_at timestamptz;

create unique index if not exists seo_rank_targets_one_primary
  on seo_rank_targets (workspace_id)
  where is_primary;

comment on column seo_rank_targets.is_primary is
  'The Market the SEO room opens on. At most one per workspace (partial unique index). False on every row means nobody has chosen and the reader infers one.';

comment on column seo_rank_targets.primary_confirmed_at is
  'When the OWNER confirmed this Market, not when we guessed it. Null on an inferred primary, and the room asks.';
