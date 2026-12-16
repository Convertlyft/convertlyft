-- Backfill referring_path for 7-day window (expand-contract migration 0120).
-- Extracts referring_path from properties JSON for events in the last 7 days.
-- Idempotent: WHERE referring_path IS NULL ensures we don't overwrite existing values.

UPDATE events_v2
SET referring_path = properties->>'referring_path'
WHERE
  referring_path IS NULL
  AND received_at >= now() - interval '7 days'
  AND properties ? 'referring_path';
