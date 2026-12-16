ALTER TABLE screenshots DROP CONSTRAINT IF EXISTS screenshots_status_check;

ALTER TABLE screenshots
  ADD CONSTRAINT screenshots_status_check
  CHECK (status IN ('pending', 'requested', 'captured', 'failed'));

COMMENT ON COLUMN screenshots.status IS
  'pending = planned by the nightly run; requested = a person asked for this page by name, which bypasses the top-N cap; captured = an image exists at storage_path; failed = CAPTURE_FAILURE_LIMIT consecutive attempts failed and last_error says why.';

CREATE INDEX IF NOT EXISTS screenshots_requested_idx
  ON screenshots (workspace_id, path)
  WHERE status = 'requested';
