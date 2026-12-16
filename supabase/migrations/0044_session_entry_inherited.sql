alter table sessions add column if not exists entry_inherited boolean not null default false;
