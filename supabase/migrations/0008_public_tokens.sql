create table funnel_public_tokens (
  id         uuid primary key default gen_random_uuid(),
  funnel_id  uuid not null references funnels (id) on delete cascade,
  token      text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create unique index idx_funnel_public_tokens_active
  on funnel_public_tokens (funnel_id)
  where revoked_at is null;
