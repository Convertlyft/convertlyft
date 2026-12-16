/**
 * L1 (docs/design/SPEED-SCALE-BUILD.md; master plan 4.2) — HOW FAST ROOMS OPEN FOR
 * REAL PEOPLE, as a daily histogram (migration 0321, `rum_room_speed`).
 *
 * The dashboard sends batches of samples ({ room, kind, ms }); this checks them, folds
 * them into (room, kind, bucket) counts, and the admin console reads a p75 per room back
 * from the counts. Nothing about a person, a workspace, a URL or a figure is kept.
 *
 * The edges are finest around the two budgets master plan Q14 sets — a warm switch
 * < 100 ms p75, a cold load < 1 s p75 — so the p75 can be read against them.
 */

/** Upper edge of each bucket, ms; the last bucket is everything above 10 s. */
export const BUCKET_EDGES_MS = Object.freeze([50, 75, 100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000, Infinity]);

export const KINDS = Object.freeze(['warm', 'warm-fetch', 'cold-hint', 'cold-nohint']);

/** Every room the dashboard's RoomSwitch serves (apps/web/src/dashboard/internals/rum.js ROOMS is the same list). */
export const ROOMS = Object.freeze([
  'home', 'ask', 'insights', 'live', 'errors', 'health', 'friction', 'analytics', 'channels', 'funnels', 'paths', 'sessions',
  'replays', 'heatmaps', 'seo', 'swaps', 'digests', 'notifications', 'install', 'setup',
  'destinations', 'developer', 'connected-apps', 'settings', 'billing',
  'page-types', // PT8 (#701): the Page types room
  'seo-reports', // CVL-540
  'reviews', // CVL-519: Site reviews
  'desk', // CVL-916: AI at work
]);

export const MAX_SAMPLES = 50;
export const MAX_MS = 60_000;
/** Under this many samples a room's p75 is not shown as a number (L1 "Done when"). */
export const MIN_SAMPLES = 50;

/** The bucket a duration falls in. */
export function bucketOf(ms) {
  return BUCKET_EDGES_MS.findIndex((edge) => ms <= edge);
}

/** Checked samples from a beacon body, or null when the body is not a beacon at all. Bad samples are dropped. */
export function readSamples(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.samples) || body.samples.length > MAX_SAMPLES) return null;
  return body.samples.filter((s) => s && typeof s === 'object'
    && ROOMS.includes(s.room)
    && KINDS.includes(s.kind)
    && Number.isInteger(s.ms) && s.ms >= 0 && s.ms <= MAX_MS);
}

/** Samples folded into counts per (room, kind, bucket), so one statement writes a whole batch. */
export function foldSamples(samples) {
  const counts = new Map();
  for (const s of samples) {
    const key = `${s.room}|${s.kind}|${bucketOf(s.ms)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, n]) => {
    const [room, kind, bucket] = key.split('|');
    return { room, kind, bucket: Number(bucket), n };
  });
}

/** One INSERT … ON CONFLICT for a folded batch: four parallel arrays, the counts added on conflict. */
export const UPSERT_SQL = `
  INSERT INTO rum_room_speed (day, room, kind, bucket, n)
  SELECT (now() AT TIME ZONE 'UTC')::date, r, k, b, c
    FROM unnest($1::text[], $2::text[], $3::smallint[], $4::int[]) AS t(r, k, b, c)
  ON CONFLICT (day, room, kind, bucket) DO UPDATE SET n = rum_room_speed.n + EXCLUDED.n`;

export function upsertParams(folded) {
  return [folded.map((f) => f.room), folded.map((f) => f.kind), folded.map((f) => f.bucket), folded.map((f) => f.n)];
}

/**
 * The p75 of one (room, kind) histogram, as the upper edge of the bucket it lands in.
 * `counts` is a 16-long array (index = bucket). null when there are no samples.
 */
export function p75OfCounts(counts) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (!total) return null;
  const rank = Math.ceil(0.75 * total);
  let seen = 0;
  for (let i = 0; i < counts.length; i += 1) {
    seen += counts[i];
    if (seen >= rank) return BUCKET_EDGES_MS[i];
  }
  return BUCKET_EDGES_MS.at(-1);
}

/** Rows ({ room, kind, bucket, n }) summed over the window → per room and kind: samples, p75, enough. */
export function speedTable(rows) {
  const by = new Map();
  for (const r of rows) {
    const key = `${r.room}|${r.kind}`;
    if (!by.has(key)) by.set(key, new Array(BUCKET_EDGES_MS.length).fill(0));
    by.get(key)[Number(r.bucket)] += Number(r.n);
  }
  const out = [];
  for (const [key, counts] of by) {
    const [room, kind] = key.split('|');
    const samples = counts.reduce((a, b) => a + b, 0);
    out.push({ room, kind, samples, p75Ms: p75OfCounts(counts), enough: samples >= MIN_SAMPLES });
  }
  return out.sort((a, b) => ROOMS.indexOf(a.room) - ROOMS.indexOf(b.room) || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
}
