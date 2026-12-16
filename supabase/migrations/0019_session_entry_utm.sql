alter table sessions add column entry_utm_source text;
alter table sessions add column entry_utm_medium text;
alter table sessions add column entry_utm_campaign text;
alter table sessions add column entry_utm_term text;
alter table sessions add column entry_utm_content text;
alter table events_v2 add column utm_term text;
alter table events_v2 add column utm_content text;
