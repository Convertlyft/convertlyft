/**
 * Lists changed on 2026-10-21 (CVL-399 item 4) for rule 1 (ours) of the one classifier, `error-owner.ts`. Dated like
 * `error-owner-lists-2026-09-29.ts`: a rule change is a new file and a new `OWNER_RULES_VERSION`, so stored history
 * is never silently re-placed.
 *
 * Measured dogfooding on convertlyft.example, 2026-10-21: the tag's own /rec.js errors were stored as the site's
 * ("Your site's code is failing"). The 2026-09-29 path list named only tracker, tracker-main, replay and heatmap,
 * so on convertlyft.example itself every file the tag has loaded since (packages/tracker/build-tag.mjs: rec, picker,
 * swap, tracker-swaps) and the recording upload (/api/replay/rec) fell through to rule 8 as the site's own code.
 *
 * pure data — no imports, no I/O.
 */

/** Rule 1: the tag's own paths — every file build-tag.mjs emits, and the ingest lanes it posts to. */
export const CONVERTLYFT_TAG_PATH =
  /^\/(?:(?:tracker|tracker-main|tracker-swaps|rec|replay|heatmap|picker|swap)\.js$|api\/(?:ingest|public\/|replay\/(?:ingest|rec)$|heatmap\/ingest$))/;

