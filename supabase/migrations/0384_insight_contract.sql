alter table insights add column if not exists lever jsonb;
alter table insights add column if not exists comparison jsonb;
alter table insights add column if not exists at_stake jsonb;
alter table insights add column if not exists early_signal boolean;
alter table insights add column if not exists gate_shown boolean;
alter table insights add column if not exists skill_ref text;
alter table insights add column if not exists do_text text;
alter table insights add column if not exists evidence_url text;
