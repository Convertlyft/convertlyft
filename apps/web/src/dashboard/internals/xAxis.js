// The x-axis label row of every dashboard chart.
//
// WHY 28 AND NOT 24. MUI X gives a tick label `height - 6 (tick) - 3 (gap)`
// of vertical room and shortens any label taller than that — and since
// cutting characters cannot make text shorter in height, a too-tall label
// becomes ''. It measures labels at 12 px and caches each string's size for
// the life of the page. At 24 the room was 15 px: a label measured in
// Schibsted Grotesk (15 px) fitted, but a render that lands while the webfont
// is still loading measures in the fallback font (Segoe UI, 16 px), so those
// labels stayed blank for good while hover still named them. On Home that was
// every date of the first render — the trailing 30 days, before /summary
// answers (app audit 2026-09-30); every other chart with a 24 px row had the
// same fault. 28 leaves 19 px. Pinned by tests/x-axis.test.ts; seen on the
// real pages by tests/e2e/chart-ticks.pw.mjs.
export const X_AXIS_HEIGHT = 28;

// Every other date, but never none: a one-day range keeps its only date.
export const everyOtherDate = (count) => (_value, i) => count === 1 || (i + 1) % 2 === 0;
