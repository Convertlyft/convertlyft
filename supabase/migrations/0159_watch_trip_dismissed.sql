alter table watch_trips add column if not exists dismissed_at timestamptz;

comment on column watch_trips.dismissed_at is
  'When the owner dismissed this episode from the Ask feed (D5). NULL means '
  'they have not. Distinct from cleared_at, which means the rule stopped '
  'tripping — a fact about the site, not a decision about the card.';

create index if not exists idx_watch_trips_feed
  on watch_trips (workspace_id, first_seen_at desc)
  where cleared_at is null and dismissed_at is null;
