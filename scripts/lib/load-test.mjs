// LOAD TEST — the arithmetic behind scripts/load-test-ingest.mjs (pricing spec
// §8.4d: "load-test the hot database at the capacity steps"). Pure, no I/O,
// vitest-seamed (scripts/tests/load-test-ingest.test.ts).

/** Measured on outside traffic, Sep 2026 (pricing spec §1): events per visit. */
export const EVENTS_PER_VISIT = 7.98;
/**
 * The ingest route's own batch ceiling. The route the tag posts to is INGEST_ENDPOINT
 * (apps/connect-server/lib/snippet.ts): convertlyft.example/api/ingest, which the stats
 * deployment serves through staging/api/_lib/archive-router.mjs from the bundled
 * `.archive/web/app/api/ingest/route.ts` (scripts/archive-routes.mjs generates the
 * function file) — BATCH_MAX there, pinned by scripts/tests/load-test-ingest.test.ts.
 */
export const BATCH_MAX = 100;

/**
 * The steady event rate a plan step implies, and the peak the test drives:
 * a month's visits spread over the month, times events per visit, times a
 * peak factor (traffic is not flat; 10x the average is the test's default).
 */
export function rateFor(visitsPerMonth, peak = 10) {
  const visitsPerSecond = visitsPerMonth / (30 * 86_400);
  const average = visitsPerSecond * EVENTS_PER_VISIT;
  return { visitsPerSecond, averageEventsPerSecond: average, peakEventsPerSecond: average * peak };
}

/** The p-th percentile of a SORTED ascending array, nearest-rank; null when empty. */
export function percentile(sorted, p) {
  if (!Array.isArray(sorted) || sorted.length === 0) return null;
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1];
}

/** One synthetic visit: `n` events for one visitor in one session, the shape the tag sends. */
export function visitEvents(workspaceKey, n, now = Date.now(), ids = { visitor: crypto.randomUUID(), session: crypto.randomUUID() }) {
  const events = [];
  for (let i = 0; i < n; i += 1) {
    events.push({
      workspace_key: workspaceKey,
      event_key: i === 0 ? 'page_view' : i % 3 === 0 ? 'click' : 'page_view',
      event_id: crypto.randomUUID(),
      // events_v2.visitor_id is a uuid (0013); the session id is text and carries the marker.
      visitor_id: ids.visitor,
      session_id: `load-${ids.session}`,
      occurred_at: new Date(now + i * 1_000).toISOString(),
      path: i % 2 === 0 ? '/' : '/load-test',
      properties: { load_test: true },
    });
  }
  return events;
}

/** Split a list into batches the route accepts. */
export function batches(events, size = BATCH_MAX) {
  const out = [];
  for (let i = 0; i < events.length; i += size) out.push(events.slice(i, i + size));
  return out;
}

/** The report, from what was measured. Latencies in ms. */
export function summarize(samples, started, finished) {
  const sorted = [...samples.map((s) => s.ms)].sort((a, b) => a - b);
  const seconds = Math.max(0.001, (finished - started) / 1000);
  const sent = samples.reduce((n, s) => n + s.events, 0);
  const accepted = samples.reduce((n, s) => n + (s.accepted ?? 0), 0);
  const byStatus = {};
  for (const s of samples) byStatus[s.status] = (byStatus[s.status] ?? 0) + 1;
  return {
    requests: samples.length,
    events_sent: sent,
    events_accepted: accepted,
    seconds: Number(seconds.toFixed(1)),
    events_per_second: Number((sent / seconds).toFixed(2)),
    latency_ms: { p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99), max: sorted.at(-1) ?? null },
    by_status: byStatus,
  };
}
