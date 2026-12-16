/*!
 * Convertlyft swap engine (preview loader for the lite tag).
 *
 * Bundles dom-mutator 0.7.0 (MIT) — Copyright (c) 2021 Jeremy Dorn.
 * https://github.com/growthbook/dom-mutator/blob/master/LICENSE
 *
 * Full third-party notices: packages/tracker/THIRD-PARTY-NOTICES.md
 */
/**
 * /swap.js — the swap engine as its own file, loaded ONLY by the lite boot on an owner's
 * `?cvl_preview=` visit (boot-core.ts). Visitors never download it: a workspace with live swaps
 * is served the full boot (/tracker-swaps.js), which runs the same engine pre-paint.
 */
import { runSwaps } from './swap';

(window as unknown as { __cvlSwap?: typeof runSwaps }).__cvlSwap = runSwaps;
