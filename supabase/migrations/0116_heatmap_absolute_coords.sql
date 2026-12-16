ALTER TABLE heatmap_points
  ADD COLUMN IF NOT EXISTS y_abs        integer,
  ADD COLUMN IF NOT EXISTS x_pct_doc    real,
  ADD COLUMN IF NOT EXISTS target_fixed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS element_text text;

COMMENT ON COLUMN heatmap_points.y_abs IS
  'Absolute pixels from the document top (clientY + scrollY). NULL for rows captured before CVL-317; the reader falls back to page_y_pct rescaled by doc_h and labels them as such.';
COMMENT ON COLUMN heatmap_points.x_pct_doc IS
  'Horizontal position as a percentage of documentElement.clientWidth, which excludes the scrollbar that x_pct''s innerWidth counts. NULL for rows captured before CVL-317.';
COMMENT ON COLUMN heatmap_points.target_fixed IS
  'The sample landed on an element that rides with the viewport (position fixed or sticky). Such points are excluded from BOTH halves of the below-the-fold figure: a sticky header is at every scroll offset and at no page position.';
COMMENT ON COLUMN heatmap_points.element_text IS
  'The words on the element the pointer was over — page copy only. Owner decision 2026-08-23, reversing structural-identity-only. The tracker refuses to read input, textarea, select, anything inside one, and any data-cvl-no-capture subtree, so a typed value can never reach this column.';

CREATE INDEX IF NOT EXISTS heatmap_points_signal_idx
  ON heatmap_points (workspace_id, path, device, y_abs)
  WHERE y_abs IS NOT NULL;
