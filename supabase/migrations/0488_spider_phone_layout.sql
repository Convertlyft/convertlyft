alter table spider.pages add column if not exists phone_layout text collate "C";

insert into spider.schema_version (version, name) values
  (38, 'phone-layout')
on conflict (version) do nothing;
