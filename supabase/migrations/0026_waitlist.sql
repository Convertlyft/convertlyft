create table if not exists waitlist (
  id         uuid primary key default gen_random_uuid(),
  email      text not null,
  created_at timestamptz not null default now()
);

create unique index if not exists idx_waitlist_email on waitlist (email);

alter table waitlist enable row level security;
