alter table workspaces
  add column leak_min_sample integer not null default 30;
