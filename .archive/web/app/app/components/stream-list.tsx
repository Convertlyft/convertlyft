'use client';

import { stageDotColor } from '../funnel-style';

export interface StreamEvent {
  event_id: string;
  event_key: string;
  stage_key: string | null;
  unmapped?: boolean;
  occurred_at: string;
}

/** Where the panel's backfill stands — decides which zero-state sentence is true. */
export type StreamLoadState = 'loading' | 'ok' | 'error';

/**
 * One event can arrive twice — in the mount backfill AND as a live frame
 * (CVL-132 panel MEDIUM #1). Dedupe by event_id, first occurrence wins,
 * newest-first inputs, capped to the panel's 50.
 */
export function mergeStreamEvents(
  first: StreamEvent[],
  second: StreamEvent[],
  limit = 50,
): StreamEvent[] {
  const seen = new Set<string>();
  const merged: StreamEvent[] = [];
  for (const event of [...first, ...second]) {
    if (seen.has(event.event_id)) continue;
    seen.add(event.event_id);
    merged.push(event);
    if (merged.length === limit) break;
  }
  return merged;
}

function timeAgo(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Live event stream: clean rows, a stage-colored dot, relative time. */
export default function StreamList({
  events,
  stageKeys,
  loadState,
  liveArrived,
}: {
  events: StreamEvent[];
  stageKeys: string[];
  /** Backfill status: the waiting copy is only TRUE after a successful, empty load (CVL-135). */
  loadState: StreamLoadState;
  /** A live frame arrived this session — the "just saw" banner is only true then. */
  liveArrived: boolean;
}) {
  if (events.length === 0) {
    // Never the install copy on a failed load: the tag may be working fine —
    // telling an owner to re-install over a network blip is the text-lies
    // failure this panel exists to avoid (CVL-132 finding #5).
    if (loadState === 'error') {
      return (
        <p className="muted" style={{ margin: 0 }}>
          Couldn&apos;t load recent activity — retrying.
        </p>
      );
    }
    if (loadState === 'loading') return null;
    return (
      <p className="muted" style={{ margin: 0 }}>
        Waiting for your first visitor… paste the code above into your website, open a page, and
        we&apos;ll show them here the moment they arrive.
      </p>
    );
  }
  return (
    <>
      {/* Calm operator: a fact, not a cheer (BRAND.md §Voice) — and only a
          fact when a LIVE event arrived; backfilled history is not "just saw". */}
      {liveArrived ? (
        <p className="banner-success">It&apos;s working — we just saw your first visitor.</p>
      ) : null}
      <ul className="stream-list">
        {events.map((event) => (
          <li key={event.event_id} className="stream-row">
            <span>
              <span
                className="dot"
                style={{ background: stageDotColor(event.stage_key ?? null, stageKeys) }}
              />
              {event.event_key}
              {event.unmapped ? (
                // Unmapped is a gap, not a warning — muted, like the mapped
                // stage note beside it (BRAND.md: amber is a leak, and a
                // stage-less event has not leaked anything).
                <span className="muted"> (no stage yet)</span>
              ) : event.stage_key ? (
                <span className="muted"> ({event.stage_key})</span>
              ) : null}
            </span>
            <span className="muted small">{timeAgo(event.occurred_at)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
