/**
 * The side-by-side. Matched crops of the SAME three moments from each of the
 * three brand-direction candidates, captured at one viewport (1440×1000,
 * deviceScaleFactor 1.5) in a single pass so nothing about the comparison
 * flatters one direction over another.
 *
 * Why these three moments:
 *  · hero — the first viewport is where a direction either lands or does not.
 *  · briefing — the same artefact in three registers: a dark specimen laid on
 *    paper (A), a terminal readout (B), a light document on a desk (C). This is
 *    the single clearest read on what each direction believes the product is.
 *  · receipts — the differentiator, and the place the three diverge most: a
 *    printed appendix (A), a passing test report (B), a quiet checked list (C).
 *
 * These are screenshots for the chooser page only. They are deleted with the
 * rest of /preview once a direction wins.
 */
export type Crop = { src: string; width: number; height: number };

export const COMPARE: Record<'a' | 'b' | 'c', { hero: Crop; brief: Crop; receipts: Crop }> = {
  a: {
    hero: { src: '/preview-shots/compare/a-hero.webp', width: 2160, height: 1500 },
    brief: { src: '/preview-shots/compare/a-brief.webp', width: 1024, height: 563 },
    receipts: { src: '/preview-shots/compare/a-receipts.webp', width: 925, height: 1024 },
  },
  b: {
    hero: { src: '/preview-shots/compare/b-hero.webp', width: 2160, height: 1500 },
    brief: { src: '/preview-shots/compare/b-brief.webp', width: 1024, height: 439 },
    receipts: { src: '/preview-shots/compare/b-receipts.webp', width: 791, height: 1024 },
  },
  c: {
    hero: { src: '/preview-shots/compare/c-hero.webp', width: 2160, height: 1500 },
    brief: { src: '/preview-shots/compare/c-brief.webp', width: 1024, height: 612 },
    receipts: { src: '/preview-shots/compare/c-receipts.webp', width: 685, height: 1024 },
  },
};

/** Measured on the live pages, not estimated. Length is a real cost of a direction. */
export const HEIGHTS: Record<'a' | 'b' | 'c', { desktop: number; mobile: number }> = {
  a: { desktop: 16226, mobile: 16867 },
  b: { desktop: 15260, mobile: 17068 },
  c: { desktop: 18414, mobile: 19627 },
};
