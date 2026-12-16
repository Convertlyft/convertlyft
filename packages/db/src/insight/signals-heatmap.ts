/**
 * Stage 1's heatmap reader.
 *
 * Split out of `signals.ts` for the same reason as the search lane: it is a
 * self-contained substrate with its own vocabulary and its own caveats, and it
 * is the half a reader looking at funnels never needs to scroll past.
 *
 * Acyclic by construction — it takes a `push` callback rather than importing
 * `signals.ts`'s private one, so stage 1's core imports this and this imports
 * nothing but the vocabulary.
 */

import type { SubjectKind } from './types';

/** How this module hands a measurement back. */
export type Push = (
  key: string,
  subjectKind: SubjectKind,
  subject: string,
  n: number,
  denominator: number | null,
  meta?: Record<string, unknown>,
) => void;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * THE HEATMAP AGGREGATE — one row per page per device, from
 * `HEATMAP_SIGNAL_SQL`. Deliberately not the 1% grid: the grid is a rendering
 * payload and far too large to carry into a weekly job. What a rule can reason
 * about is which pages get attention, how deep it goes, and what it lands on.
 *
 * THREE THINGS ABOUT THESE NUMBERS, each of which is a way a sentence could
 * lie about them:
 *
 *  * `points` are POINTERMOVE SAMPLES — sampled every 200ms and capped at
 *    2,000 per session. They are not clicks, they are not intent, and because
 *    of that cap one determined visitor can dominate a page's total. That is
 *    why no rule uses `points` as a count of people.
 *  * `fixedShare` is the share of movement that happened on FIXED chrome, now
 *    excluded from the page map and from both halves of the depth figure. A
 *    high value is a fact about the page's furniture, not about the people.
 *  * `attentionDepthPct` and `deepestPct` are computed over rows measured with
 *    the absolute-y column AND over older rows rescaled through their own
 *    `doc_h`, and the query returns NO per-page split between those tiers.
 *    There was deliberately no backfill, because the transform would bake in
 *    the drift the new column exists to avoid. So a depth claim here would be
 *    inference presented as measurement, and no rule makes one. The fields are
 *    carried anyway so that the day the tier counts arrive, only the rule has
 *    to change.
 */
export interface HeatmapWindow {
  pages: Array<{
    path: string;
    device: string;
    points: number;
    attentionDepthPct: number | null;
    deepestPct: number | null;
    fixedShare: number | null;
    /** Up to ten, by share. `text` is a human label where one could safely be
     *  taken: never from an input, textarea or select, never from inside a form
     *  control, never from a `data-cvl-no-capture` subtree, and a typed value
     *  is length-only everywhere. A rule may print it; a rule may never imply
     *  it is what somebody typed. */
    topElements: Array<{ chain: string; text: string | null; share: number }>;
  }>;
}

/**
 * One signal per PAGE, on the device that saw the most of it.
 *
 * `HEATMAP_SIGNAL_SQL` returns a row per page AND per device, and a finding
 * said once per device is the same sentence twice on one page. The busiest
 * device is the one an owner should open first, so it is the one that carries
 * the page. The other device's row is not lost information worth a second
 * finding — it is the same page, and the fix is on the page.
 */
export function heatmapSignals(heatmap: HeatmapWindow | null | undefined, push: Push): void {
  const best = new Map<string, HeatmapWindow['pages'][number]>();
  for (const page of heatmap?.pages ?? []) {
    if (!page?.path) continue;
    const held = best.get(page.path);
    if (!held || num(page.points) > num(held.points)) best.set(page.path, page);
  }
  for (const [path, page] of best) {
    push('heatmap.attention', 'page', path, num(page.points), null, {
      device: page.device,
      attentionDepthPct: page.attentionDepthPct ?? null,
      deepestPct: page.deepestPct ?? null,
      fixedShare: page.fixedShare ?? null,
      topElements: page.topElements ?? [],
    });
  }
}
