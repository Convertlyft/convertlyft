/**
 * Shared ingest payload caps — the ONE source of truth consumed by BOTH
 * validate-ingest (server 400 enforcement) and the tracker bundle (client
 * pre-check so a developer gets a console.warn instead of a silent server
 * reject). Never fork these values; a client/server mismatch produces
 * silent over-cap drops. Pure module, safe to bundle into the browser.
 */
export const PROPERTIES_MAX_BYTES = 16_384; // 16 KB serialized
export const PROPERTIES_MAX_KEYS = 64; // top-level keys

/**
 * The event lane's whole-body ceiling, held on BOTH sides of gunzip
 * (`gunzipSync(raw, { maxOutputLength: INGEST_BODY_MAX_BYTES })`): a few KB of
 * gzip can inflate to gigabytes. Room for the route's 100-event batch at the
 * 16 KB properties cap plus envelopes; the tracker's own batch stops at 20
 * [removed when published: a note that named a real site or a private business detail]
 * gunzips reuses this name rather than re-typing a number.
 */
export const INGEST_BODY_MAX_BYTES = 2 * 1024 * 1024;

/** How far past its receipt an event's occurred_at may sit: ingest clamps it to now + this. The quiet
 *  check (watch-store.ts QUIET_HOURS_SQL) is exact only while this stays under its 1-hour margin. */
export const OCCURRED_AT_MAX_AHEAD_MS = 5 * 60_000;

/** How far before its receipt an event's occurred_at may sit: ingest clamps it to now - this (the dedup ledger's
 *  horizon: a parked tracker queue or a server-side purchase replays days or weeks later with its real time). The
 *  funnel reads' received_at ceiling (analytics.ts windowFilters) is lossless only while it stays this long. */
export const OCCURRED_AT_MAX_BEHIND_MS = 30 * 86_400_000;
