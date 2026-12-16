/**
 * CVL-66 / S2 — the first-event live check (PRD "First-Run & Discoverability",
 * panel v2 H9). Derived server-side from two facts the database already
 * holds — workspace age and all-time event count — so every state is
 * reachable in a route test and nothing depends on a browser timer.
 */

/**
 * CVL-104 adds `blocked`: the site's Content-Security-Policy refuses our tag,
 * so the wait is not a wait — it will never end on its own. Only ever set from
 * a policy we actually read; a site we could not reach stays in `help`.
 */
export type LiveCheckState = 'listening' | 'help' | 'confirmed' | 'blocked';

/** After this long with no event, the check switches to plain-words help. */
export const LIVE_CHECK_HELP_AFTER_MS = 15 * 60 * 1000;

/**
 * The common blockers, in the order the help state lists them. First item is
 * the one that actually fixes most installs (PRD panel v2 M10): people paste
 * [removed when published: a note that named a real site or a private business detail]
 */
export const LIVE_CHECK_BLOCKERS: readonly string[] = [
  'Visit your site in a normal browser tab so it can send its first visit',
  'The tag is on every page, inside <head>',
  'The key in the tag matches the one above',
  "It's the right site — the one this workspace is for",
  "Your site's security policy (CSP) can refuse our tag without any visible error",
  'An ad-blocker on your own browser can hide your own visit',
];

/**
 * Event count is ALL-TIME, never windowed: once a workspace has been
 * confirmed it can never fall back to listening or help on a later visit.
 */
export function liveCheckState(input: {
  eventCount: number;
  workspaceCreatedAt: string;
  now?: number;
  /** CVL-104: true only when a policy was READ and it refuses us. */
  cspBlocked?: boolean;
}): LiveCheckState {
  // A confirmed workspace is never downgraded, even by a policy that would
  // block a fresh install: events are proof the tag ran.
  if (input.eventCount > 0) return 'confirmed';
  if (input.cspBlocked) return 'blocked';
  const createdAt = Date.parse(input.workspaceCreatedAt);
  const now = input.now ?? Date.now();
  // An unparseable created_at must not fake a "listening" state forever.
  if (Number.isNaN(createdAt)) return 'help';
  return now - createdAt >= LIVE_CHECK_HELP_AFTER_MS ? 'help' : 'listening';
}
