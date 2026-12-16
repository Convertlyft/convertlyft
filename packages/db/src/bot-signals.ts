/**
 * CVL-355 (tracker v2 S6) — the headless-bot signal contract, rybbit's set.
 *
 * ONE source of truth consumed by BOTH the tracker bundle (which detects the
 * signals in the live environment and sends the bitmask `_bsm`) and
 * /api/ingest (which recomputes the score `_bs` from the mask via these same
 * weights, so a client can never claim a score its mask does not add up to —
 * the same never-fork contract as ua-denylist. Pure module: no imports, no
 * DOM, safe to bundle into the browser tracker.
 *
 * Observability ONLY: nothing here filters. `bot_filtered` and the UA
 * denylist keep deciding; this makes headless traffic COUNTABLE, so "bot
 * traffic absent, not zero" stays provable per workspace.
 */

export interface BotSignal {
  /** Single distinct bit in `_bsm`. */
  bit: number;
  /** Contribution to `_bs` when the bit is set. */
  weight: number;
  /** Stable name — used by tests and any report that unpacks the mask. */
  name: string;
}

export const BOT_SIGNALS: readonly BotSignal[] = [
  // navigator.webdriver or an automation framework's injected global
  // (Cypress, Playwright, PhantomJS, Nightmare). The strongest single signal.
  { bit: 1, weight: 5, name: 'automation_global' },
  // A screen with no dimensions — no real display has 0×0 geometry.
  { bit: 2, weight: 3, name: 'zero_screen' },
  // outerWidth below innerWidth (or 0): a window without chrome around it,
  // the classic headless geometry.
  { bit: 4, weight: 2, name: 'outer_lt_inner' },
  // A Chrome UA without window.chrome — headless Chromium forgets to fake it.
  { bit: 8, weight: 3, name: 'chrome_missing' },
  // The SwiftShader software renderer — GPU-less environments. Alone it reaches LIKELY_BOT_SCORE (CVL-523): a
  // [removed when published: a note that named a real site or a private business detail]
  // [removed when published: a note that named a real site or a private business detail]
  { bit: 16, weight: 5, name: 'swiftshader' },
  // An empty plugins array on a desktop Chrome UA — real desktop Chrome
  // ships a fixed PDF plugin set. Weak alone (weight 1): some privacy
  // configurations empty it too.
  { bit: 32, weight: 1, name: 'no_plugins' },
  // CVL-476: a UA claiming Chrome or Firefox 71+ on an engine without globalThis (every real one has had it since 71 and
  // 65): an older engine lying about itself, as the 2026-10-21 "Chrome 91" burst on convertlyft.example did. Alone it
  // reaches LIKELY_BOT_SCORE: no real browser of those versions trips it.
  { bit: 64, weight: 5, name: 'engine_mismatch' },
];

/** Every known bit — a client-sent mask is clamped to this before scoring. */
export const BOT_SIGNAL_ALL_BITS = BOT_SIGNALS.reduce((m, s) => m | s.bit, 0);

/**
 * CVL-388 S5: the score at which a session is flagged likely_bot (and left out of baselines): the automation
 * global or SwiftShader alone, or two of the medium signals. no_plugins (weight 1) alone never reaches it.
 */
export const LIKELY_BOT_SCORE = 5;

/** The score a mask adds up to under the shared weights. */
export function botScoreFromMask(mask: number): number {
  let score = 0;
  for (const s of BOT_SIGNALS) if (mask & s.bit) score += s.weight;
  return score;
}
