/**
 * WHICH ARM A VISITOR IS IN — decided with no request, no storage, and no
 * coordination.
 *
 * THIS SHAPE IS FORCED BY THE PRODUCT'S ONE REAL MOAT. `docs/DESIGN.md` §10c.3.1
 * forbids a network round-trip before a swap decides, because that round-trip is
 * what makes every personalisation vendor flicker. The swap plan is already
 * baked into `/tracker.js`, so by the time a visitor's browser has the tag it
 * has the rules. Assignment must hold to the same standard: a bucketing call
 * that asked a server which arm somebody is in would reintroduce exactly the
 * latency the compile exists to remove.
 *
 * So it is a hash of two things the browser already has — the visitor id and
 * the experiment id — and nothing else. Deterministic, so the same person gets
 * the same arm on every page and every visit without anything being written
 * down. Independent per experiment, so two experiments running at once do not
 * correlate their arms and confound each other.
 *
 * PER VISITOR, NOT PER SESSION (D5). `visitor_id` is a UUID in a one-year
 * cookie mirrored to localStorage precisely to survive WebKit ITP capping
 * script-written cookies at seven days. Conversion on this product is not
 * within-session — the funnel work exists because the path spans visits — so
 * session assignment would systematically misattribute the conversions that
 * matter most.
 *
 * ITS HONEST LIMIT: client-side identity churns. Cleared storage is a new
 * person, and another device is always a new person. Those visitors are
 * re-bucketed, which is reported as a reassignment rate beside the result
 * rather than hidden — a test with heavy churn should LOOK less trustworthy,
 * because it is.
 *
 * See `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` §6.3.
 */

/**
 * FNV-1a, 32-bit. Chosen for what it is not: it is not a security primitive and
 * nothing here pretends otherwise. What matters is that it is stable across
 * every JavaScript engine, fast enough to run before first paint, and spreads
 * ordinary UUID inputs evenly — which a cheaper sum of char codes does not, and
 * a cryptographic hash would buy at a cost the critical path cannot pay.
 *
 * The `>>> 0` keeps it unsigned: JavaScript's bitwise operators work on signed
 * 32-bit integers, so without it half the hashes come back negative and every
 * one of those lands in arm zero.
 */
export function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    // The FNV prime, as shifts: Math.imul keeps the multiply in 32 bits rather
    // than drifting into float territory past 2^53.
    h = Math.imul(h, 0x01000193);
  }
  // THE FINALIZER IS NOT DECORATION — it was added because a test caught the
  // defect it fixes. FNV-1a avalanches its HIGH bits well and its low bits
  // poorly, and `% 100` reads exactly the low bits. With the experiment id at
  // the end of the hashed string, two experiments whose ids differ in the last
  // byte produced buckets that differed by a near-constant amount: measured
  // over 400 visitors, arms agreed 35% of the time instead of the ~50% two
  // independent assignments must give. Anti-correlated arms mean two live
  // experiments confound each other and neither result means anything.
  //
  // This is MurmurHash3's fmix32, which exists for precisely this job: spread
  // the entropy across all 32 bits so the low ones are as good as the high.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** A visitor's position on the 0–99 line for ONE experiment. */
export function bucketOf(visitorId: string, experimentId: string): number {
  // The separator matters: without it, visitor "ab" + experiment "c" and
  // visitor "a" + experiment "bc" are the same string and therefore the same
  // bucket, which correlates arms across experiments for no visible reason.
  return hash32(`${visitorId}:${experimentId}`) % 100;
}

/**
 * The arm index for a visitor, given the split.
 *
 * `split` is percentages, control first, summing to 100 — the same array the
 * `swap_experiments.arms_split` column holds. Returns the index into that
 * array, so arm 0 is always the control.
 */
export function armFor(visitorId: string, experimentId: string, split: readonly number[]): number {
  if (split.length === 0) return 0;
  const bucket = bucketOf(visitorId, experimentId);
  let edge = 0;
  for (let i = 0; i < split.length; i += 1) {
    edge += split[i] ?? 0;
    if (bucket < edge) return i;
  }
  // A split that does not reach 100 leaves a tail of buckets with no arm. The
  // last arm takes them rather than the visitor falling out of the experiment
  // silently — a visitor in no arm is a visitor counted by nothing, which is
  // worse than a slightly uneven split and much harder to notice.
  return split.length - 1;
}
