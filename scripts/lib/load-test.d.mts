// Hand-written declarations for load-test.mjs (the precedent is apps/web/vendor-calls.d.mts):
// the root typecheck covers scripts/tests, and the script's lib is plain JavaScript.

/** Measured on outside traffic, September 2026 (pricing spec §1). */
export const EVENTS_PER_VISIT: number;
/** The live ingest route's batch cap. */
export const BATCH_MAX: number;

export interface Rate {
  visitsPerSecond: number;
  averageEventsPerSecond: number;
  peakEventsPerSecond: number;
}
export function rateFor(visitsPerMonth: number, peak?: number): Rate;

/** The p-th percentile of a SORTED ascending array, nearest-rank; null when empty. */
export function percentile(sorted: number[], p: number): number | null;

/** One event in the shape the tag sends. */
export interface LoadEvent {
  workspace_key: string;
  event_key: string;
  event_id: string;
  visitor_id: string;
  session_id: string;
  occurred_at: string;
  path: string;
  properties: { load_test: true };
}
export function visitEvents(workspaceKey: string, n: number, now?: number, ids?: { visitor: string; session: string }): LoadEvent[];
export function batches<T>(events: T[], size?: number): T[][];

/** One request as measured: latency, events sent, events the route accepted, the status it answered. */
export interface LoadSample {
  ms: number;
  events: number;
  accepted?: number;
  status: number | string;
}
export interface LoadReport {
  requests: number;
  events_sent: number;
  events_accepted: number;
  seconds: number;
  events_per_second: number;
  latency_ms: { p50: number | null; p95: number | null; p99: number | null; max: number | null };
  by_status: Record<string, number>;
}
export function summarize(samples: LoadSample[], started: number, finished: number): LoadReport;
