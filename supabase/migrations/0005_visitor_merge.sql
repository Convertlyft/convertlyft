alter table visitors
  add column merged_into uuid references visitors (id);
