/**
 * The boot↔main handoff contract — ONE declaration, imported by both sides.
 *
 * boot.ts (served as /tracker.js) installs a capture shim per event family
 * and buffers what fires before /tracker-main.js arrives; tracker.ts drains
 * the buffer through its real handlers. A family added to one side but not
 * the other loses pre-load events silently — exactly the loss the split
 * promises cannot happen — so the list and the state shape live here, and
 * tracker.ts types its drain map over BOOT_EVENT_TYPES so a drift is a
 * compile error, not a quiet gap.
 */

/** Every event family the main tag consumes from the page. */
export const BOOT_EVENT_TYPES = [
  'error', 'unhandledrejection', 'click', 'touchstart', 'touchend',
  'change', 'submit', 'focusin', 'copy', 'cut', 'play', 'pause', 'ended', 'message',
] as const;

/**
 * T4 (plan Q5) — the handoff's contract number. Boot stamps it on __cvlB.c. The main tag replays the
 * buffer only when it matches; on a mismatch it still removes the shims and still reads `s` and
 * `cfg` (cfg carries mask_paths — skipping it would switch masking off), and only skips `q`.
 * A boot without `c` predates the number and has THIS shape, so it counts as 1: the boots already
 * cached in browsers and on CDNs keep their buffer through the rollout.
 *
 * Old main tags cannot read this number, so `s`, `cfg`, `q` and `h` are ADD-ONLY forever:
 * never rename or retype them. Bump the number only for a change to `q`'s items.
 */
export const BOOT_CONTRACT = 1;

export type BootEventType = (typeof BOOT_EVENT_TYPES)[number];

export interface BootState {
  /** Contract number (BOOT_CONTRACT). Absent on boots built before it existed = 1. */
  c?: number;
  /** The install script element — the main tag reads its data-* attributes. */
  s: Element;
  /** Baked config passthrough (the serve route rewrites boot's sentinel). */
  cfg: string;
  /** Buffered [type, event] pairs, dispatch order. */
  q: Array<[string, Event]>;
  /** The shim listeners, so the main tag can remove them. */
  h: Array<[string, EventListener]>;
}
