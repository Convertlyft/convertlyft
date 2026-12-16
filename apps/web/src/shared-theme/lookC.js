// LOOK C — "Friendly guide" (owner pick, CVL-388 grill Q19, 2026-10-17). The answer
// sentence sits in a soft blue banner, cards are softer, type is a step larger.
// Built ON the Daylight tokens in themePrimitives.jsx (brand blue, ink, the
// green/amber/red meaning law), never beside them: every colour here is either
// one of those primitives or a wash derived from the same hue.
//
// These are the ONLY colours and sizes the shared blocks (dashboard/blocks/*) may
// use; apps/web/tests/look-c-tokens.test.ts fails on a raw colour or px value
// there. Colours reach a block as CSS variables (`var(--template-palette-lookC-…)`)
// so they follow the live scheme; a colour read out of `theme.palette` in JS is
// the default scheme's (polish-guard rule 1).
import { brand, gray, green, red } from './themePrimitives';

/** Per-scheme colour tokens; merged into colorSchemes.{light,dark}.palette.lookC. */
export const lookCPalette = {
  light: {
    answerWash: brand[50], // the banner behind the answer sentence
    answerLine: brand[100],
    fixTag: 'hsl(0, 70%, 42%)', // "Fix": white on it 5.6:1
    fixWash: red[50],
    fixLine: red[100],
    growTag: brand[500], // "Grow": white on it 5.2:1
    growWash: brand[50],
    growLine: brand[100],
    goodTag: green[500], // "Good news": white on it 7.0:1
    goodWash: green[50],
    goodLine: green[100],
    tagInk: '#fff',
    up: green[500], // a change that helps; text grade
    down: 'hsl(45, 91%, 25%)', // a dip is amber, never red (voice law)
    barTrack: gray[100],
    barFill: brand[500],
  },
  dark: {
    answerWash: 'hsl(210, 55%, 14%)',
    answerLine: 'hsl(210, 45%, 26%)',
    fixTag: 'hsl(0, 65%, 46%)', // white on it 5.0:1
    fixWash: 'hsl(0, 25%, 12%)',
    fixLine: 'hsl(0, 30%, 24%)',
    growTag: brand[600], // white on it 6.8:1
    growWash: 'hsl(210, 50%, 12%)',
    growLine: 'hsl(210, 45%, 24%)',
    goodTag: green[600],
    goodWash: 'hsl(120, 30%, 10%)',
    goodLine: 'hsl(120, 30%, 22%)',
    tagInk: '#fff',
    up: green[400],
    down: 'hsl(45, 90%, 55%)',
    barTrack: gray[800],
    barFill: 'hsl(210, 98%, 55%)',
  },
};

const v = (name) => `var(--template-palette-lookC-${name})`;

/** The colour tokens as live CSS variables — what a block's `sx` uses. */
export const C = Object.fromEntries(Object.keys(lookCPalette.light).map((k) => [k, v(k)]));

/** Sizes. Spacing is the MUI 8px unit (sx `p: 2` = 16px); these are the rest. */
export const LOOK_C = {
  radius: { card: '12px', control: '8px', tag: '6px', pill: '999px' },
  // A step larger than Daylight's 14/15px body: built for owners, not analysts.
  type: {
    answer: { xs: '1.0625rem', md: '1.25rem' }, // 17 / 20
    figure: { xs: '1.75rem', md: '2rem' }, // 28 / 32 — big numbers, never truncated
    title: '1.0625rem', // 17: a card's heading
    body: '0.9375rem', // 15
    small: '0.8125rem', // 13: counts, "vs previous"
    badge: '0.6875rem', // 11: a count on an icon
  },
  tap: '44px', // the smallest thing a thumb presses (DESIGN.md 4.5)
  phoneBar: '64px', // the bottom bar's height, kept clear by the page above it
  icon: { banner: '40px', tag: '44px' },
  line: '1px',
  focus: '2px', // keyboard focus ring
  bar: '8px', // a "pages that matter" bar
};

/** One card surface for every block. */
export const cardSx = {
  bgcolor: 'background.paper',
  border: `${LOOK_C.line} solid`,
  borderColor: 'divider',
  borderRadius: LOOK_C.radius.card,
};
