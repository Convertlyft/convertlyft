alter table telegram_link_codes add column if not exists minted_by uuid;
alter table telegram_links add column if not exists linked_by uuid;

create index if not exists idx_telegram_links_linker on telegram_links (workspace_id, linked_by);
