alter table spider.pages add column if not exists page_facts text collate "C";

insert into spider.schema_version (version, name) values
  (36, 'page-facts')
on conflict (version) do nothing;
