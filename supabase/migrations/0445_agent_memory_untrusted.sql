set lock_timeout = '5s';
alter table agent_memory add column if not exists untrusted boolean not null default false;

comment on column agent_memory.untrusted is
  'A finding kept on an Ask turn that read text a stranger wrote (CVL-400). A recall returning one marks that turn untrusted.';
