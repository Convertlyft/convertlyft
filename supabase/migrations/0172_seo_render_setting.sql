alter table workspaces add column if not exists seo_render boolean;

comment on column workspaces.seo_render is
  'S14. The owner''s rendering switch for this site. NULL = nobody has said, and the crawler''s '
  'own rule decides. TRUE/FALSE = the owner overruled it, and that outranks every later crawl.';
