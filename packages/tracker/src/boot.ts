/*!
 * Convertlyft tag.
 *
 * Bundles dom-mutator 0.7.0 (MIT) — Copyright (c) 2021 Jeremy Dorn.
 * https://github.com/growthbook/dom-mutator/blob/master/LICENSE
 *
 * Full third-party notices: packages/tracker/THIRD-PARTY-NOTICES.md
 */
// ^ A `/*!` comment, so esbuild's default `legal-comments: eof` carries it
// into the MINIFIED artifact rather than stripping it. docs/DESIGN.md §10c.6:
// attribution is the ONLY obligation across this whole stack, and a notice
// that lives only in a repository is a notice nobody shipped. The banner is
// on THIS file because the boot artifact is the only one that bundles
// dom-mutator. `tests/swap.test.ts` fails if it stops travelling.
/**
 * The BOOT artifact — what /tracker.js serves after the size split.
 *
 * WHY THIS EXISTS. The full tag grew past any honest single-file budget: the
 * bug-report sweep (docs/convertlyft-bug-report-2026-08-25.md) landed 30+
 * behavioral fixes and the bundle crossed 16 KB gzipped, against a 10 KB goal.
 * Ablation measured the truth: even stripping five whole subsystems left a
 * 13 KB core, so a sub-10 KB single file means deleting behavior. This is the
 * industry answer instead (PostHog, gtag, Sentry all ship it): a tiny
 * synchronous capture shim that misses NOTHING, plus the full tag loaded
 * async as `/tracker-main.js`.
 *
 * WHAT IT DOES — three things, nothing else:
 *
 *  1. Installs capture-phase listeners for every event family the main tag
 *     consumes, buffering the raw Event objects. `composedPath()[0]` is only
 *     meaningful during dispatch, so the resolved target is stashed on the
 *     event eagerly (`__cvlT`) for the main tag's handlers to read back.
 *  2. Stashes the install context on `window.__cvlB` — the script element,
 *     the baked workspace config (the serve route rewrites THIS file's
 *     sentinel; the main artifact is served statically), and the buffer.
 *  3. Injects <script async src=".../tracker-main.js">. When the main tag
 *     initializes it removes these shims, replays the buffer through its real
 *     handlers in order, and deletes `__cvlB`.
 *
 * WHAT IS LOST: nothing buffered. The only structural gap is a session that
 * ends before the (same-origin, cacheable) main artifact executes — a
 * sub-script-load bounce, which the previous single file also lost to
 * parse/exec time, just with a smaller window. Scroll is deliberately not
 * buffered: depth is positional, and the main tag measures the live position
 * the moment it arrives (BUG-28's settle measurement).
 *
 * The tracker NEVER throws in the host page — same contract as the main tag.
 */

// SWAPS (docs/DESIGN.md §10c, Phase 8c) — the swap engine runs HERE, in the
// boot artifact, because this is the only part of the tag that executes before
// the page paints. /tracker-main.js is async and arrives long after. The plan
// is already in this file (the serve route bakes tracker_config into the
// sentinel below), so a swap costs no request at all.
import { runSwaps } from './swap';
import { boot } from './boot-core';

// CVL-357: the serve route replaces this literal with the workspace's JSON
// config when the snippet loads /tracker.js?k=<key>. Boot passes it through;
// the main artifact reads it from __cvlB.cfg.
//
// IT MUST APPEAR EXACTLY ONCE IN THE BUILT ARTIFACT. The serve route does ONE
// string replace (`src.replace(lit, …)`, .archive/web/app/api/public/tracker),
// so a minifier that inlined this literal at two use sites would leave the
// second one as the raw sentinel — a tag that parses its own placeholder.
// Phase 8c added a second reader (the swap engine), so the value is taken
// ONCE into `cfgRaw` below and every later use reads that. `tests/swap.test.ts`
// asserts the built file still carries the sentinel exactly once.
const BAKED_CONFIG_RAW = '__CVL_CONFIG__';

// T4 (SPEED-SCALE-BUILD, tracking tag): this is the FULL boot, built as /tracker-swaps.js and served
// by the route only when tracker_config.swaps exists. The body is boot-core.ts, shared with the lite
// /tracker.js; this entry adds the swap engine, which runs pre-paint.
boot(BAKED_CONFIG_RAW, runSwaps);
