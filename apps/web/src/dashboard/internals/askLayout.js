// R4 / D8a — WHERE THE EVIDENCE SITS, as numbers rather than as taste.
//
// WHAT WAS WRONG. Measured at 1745px: a centred 48rem column left about 390px
// of empty canvas on each side, and the readings were stacked under the prose,
// so checking a figure meant scrolling away from the sentence that used it.
//
// THE WIDTH IS ASKED OF THE THREAD, NOT THE WINDOW, and that is load-bearing:
// the same component renders inside a ~420px floating pane. When this was a
// viewport breakpoint, a 1440px desktop put the turn into two columns inside
// 380px of panel and the prose column resolved to THIRTY-SIX PIXELS — one word
// per line, measured on production 2026-08-31.

/** The answer's measure, capped. 46rem at 16px is ~736px: about 80 characters
 *  to the line at this body size, which is the top of the readable range. It
 *  is a CAP, not a width — below the cap the column simply takes what the
 *  thread can give it. */
export const ANSWER_MAX_REM = 46;

/** The readings column. 320 is the narrowest that holds a label and its figure
 *  on one line; 440 is where a two-word label stops earning more room and the
 *  answer should have it instead. */
export const READINGS_MIN = 320;
export const READINGS_MAX = 440;

/** The gap between the two columns, in px, matching the theme's spacing(3). */
export const COLUMN_GAP = 24;

/**
 * The narrowest THREAD that gets two columns.
 *
 * Not a round number and not a viewport: it is a readable measure (36rem, the
 * floor of readable, not the cap above) plus the narrowest useful readings
 * column plus the gap. A thread narrower than this cannot show both without
 * squeezing one of them below the width it needs to be legible, so it shows
 * one at a time instead.
 */
export const TWO_COLUMN_AT = 36 * 16 + READINGS_MIN + COLUMN_GAP;

/** The container query the components use, so the CSS and this module cannot
 *  drift apart on the number. */
export const WIDE_SLAB = `@container askthread (min-width: ${TWO_COLUMN_AT}px)`;

/** @param {number} threadWidth @returns {'columns' | 'tabs'} */
export function answerLayout(threadWidth) {
  return threadWidth >= TWO_COLUMN_AT ? 'columns' : 'tabs';
}

/** The narrow layout's second tab. The count sits in the label so the evidence
 *  is one tap away AND says how much of it there is (story 10). */
export function readingsTabLabel(count) {
  return count > 0 ? `Readings · ${count}` : 'Readings';
}
