// [removed when published: a note that named a real site or a private business detail]
// "From Google", 38 against 18, read "too few to compare"). The change shows when both periods have at
// least COUNT_FLOOR; under that, a screen shows both numbers and never a percent. Nothing before has no
// change at all. Rates keep their own visit floor (RATE_FLOOR below).

export const COUNT_FLOOR = 10;

/** The whole-number % change of a count, or null when either period is under COUNT_FLOOR (or there was none before). */
export function countPct(cur, prev) {
  if (cur == null || prev == null || prev === 0 || cur < COUNT_FLOOR || prev < COUNT_FLOOR) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

// CVL-921 S6 (owner ruling 15 Nov): the same file holds the rate floor and the change a tile shows, so the SEO
// Overview, Traffic's lead line and the Monday report follow the rule Home follows.

/** A RATE is printed as a percent, and compared with the period before, only from this many visits. */
export const RATE_FLOOR = 20;

/**
 * The change beside a count on a tile (blocks/Tile.jsx `change` and `tone`): its signed % and direction, or {} under
 * the floor, where the tile's own line still shows both numbers.
 */
export function countChange(cur, prev) {
  const d = countPct(cur, prev);
  return d == null ? {} : { change: `${d > 0 ? '+' : ''}${d}%`, tone: d > 0 ? 'up' : d < 0 ? 'down' : 'flat' };
}
