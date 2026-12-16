create table if not exists seo_white_label (
  workspace_id    uuid primary key references workspaces (id) on delete cascade,
  name            text,
  logo            text,
  primary_color   text,
  accent_color    text,
  domain          text,
  domain_added_at timestamptz,
  pending_domain  text,
  pending_token   text,
  updated_at      timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_white_label_name_check') then
    alter table seo_white_label add constraint seo_white_label_name_check
      check (name is null or char_length(name) between 1 and 80);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_white_label_logo_check') then
    alter table seo_white_label add constraint seo_white_label_logo_check
      check (logo is null or (logo ~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$' and char_length(logo) <= 87500));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_white_label_colors_check') then
    alter table seo_white_label add constraint seo_white_label_colors_check
      check ((primary_color is null or primary_color ~ '^#[0-9a-f]{6}$')
         and (accent_color is null or accent_color ~ '^#[0-9a-f]{6}$'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_white_label_domain_check') then
    alter table seo_white_label add constraint seo_white_label_domain_check
      check (domain is null or (domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
                                and char_length(domain) <= 253));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_white_label_pending_check') then
    alter table seo_white_label add constraint seo_white_label_pending_check
      check ((pending_domain is null and pending_token is null)
          or (pending_domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
              and char_length(pending_domain) <= 253 and pending_token ~ '^[A-Za-z0-9]{32}$'));
  end if;
end $$;

create unique index if not exists idx_seo_white_label_domain
  on seo_white_label (domain) where domain is not null;

alter table seo_white_label enable row level security;
do $$
begin
  revoke all on seo_white_label from anon, authenticated;
exception when undefined_object then
  null;
end $$;

alter table seo_report_shares add column if not exists password_hash text;
alter table seo_report_shares add column if not exists password_attempts integer not null default 0;
alter table seo_report_shares add column if not exists password_window_started_at timestamptz;
alter table seo_report_shares add column if not exists view_count integer not null default 0;
alter table seo_report_shares add column if not exists last_viewed_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seo_report_shares_password_hash_check') then
    alter table seo_report_shares add constraint seo_report_shares_password_hash_check
      check (password_hash is null or password_hash ~ '^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_report_shares_expiry_max_check') then
    alter table seo_report_shares add constraint seo_report_shares_expiry_max_check
      check (expires_at <= created_at + interval '366 days');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seo_report_shares_counts_check') then
    alter table seo_report_shares add constraint seo_report_shares_counts_check
      check (view_count >= 0 and password_attempts >= 0);
  end if;
end $$;
