// "Needs you" and the two lists under Home's numbers, decided without a DOM
// (app audit 2026-09-30, 02-now/home). Pinned by apps/web/tests/home-lists.test.ts.

import { countryName, wholePct } from './homeFormat';
import { formatRoute } from './route';

/**
 * Rules Home leaves out of "Needs you".
 *
 * install.conversion-mapping is a KNOWN FALSE POSITIVE for a site whose purchase
 * step is mapped — every workspace's is (production read, 2026-10-01) — because
 * [removed when published: a note that named a real site or a private business detail]
 * it told an owner whose zero sales were real that conversions were "happening
 * and nothing is counting them". Delete this when install.conversion-mapping
 * honours purchase_stage_mapped; until then What to do still lists it.
 */
export const SKIP_RULES = ['install.conversion-mapping'];

const fixFirst = (c) => (c.severity === 'broken' ? 0 : 1);
const ranked = (c) => typeof c.rank === 'number';

/** #4 (owner 2026-10-11): Home carries LIKELY findings only; an early signal
 *  stays in What to do and Home says how many there are in one line. */
const isEarly = (c) => c?.kind !== 'trip' && c?.strength === 'early';

/**
 * The feed's cards in Home's order — Fix first, then the insight engine's rank,
 * then watch trips newest first — less the skipped rules and the early signals.
 * `shown` is the first `limit`, `more` what What to do holds beyond them,
 * `early` how many early signals were left for What to do. A feed from a
 * connect service that does not send `rank` yet keeps the server's own order
 * (newest first) inside each severity.
 */
export function needsYou(cards, limit = 3) {
  const all0 = (Array.isArray(cards) ? cards : []).filter((c) => !SKIP_RULES.includes(c.ruleId));
  const early = all0.filter(isEarly).length;
  const list = all0
    .filter((c) => !isEarly(c))
    .map((c, i) => ({ c, i }));
  list.sort((a, b) => {
    const sev = fixFirst(a.c) - fixFirst(b.c);
    if (sev) return sev;
    if (ranked(a.c) !== ranked(b.c)) return ranked(a.c) ? -1 : 1;
    if (ranked(a.c)) return a.c.rank - b.c.rank || a.i - b.i;
    if (a.c.kind === 'trip' && b.c.kind === 'trip') return String(b.c.detectedAt).localeCompare(String(a.c.detectedAt)) || a.i - b.i;
    return a.i - b.i;
  });
  const all = list.map(({ c }) => c);
  const shown = all.slice(0, limit);
  return { shown, more: all.length - shown.length, total: all.length, early };
}

/** "{n} early signals in What to do", or null when there are none. */
export function earlySignalsLine(early) {
  const n = Number(early) || 0;
  if (n <= 0) return null;
  return `${n.toLocaleString('en-US')} early ${n === 1 ? 'signal' : 'signals'} in What to do`;
}

/** What to do, opened on this finding when the card carries its stable key. */
export function findingHref(ws, card) {
  return formatRoute({ page: 'insights', ws, params: card?.stableKey ? { focus: card.stableKey } : {} }, {});
}

/** A store's own "this step loses most people" finding, if the feed holds one. */
export function stepFinding(cards) {
  return (Array.isArray(cards) ? cards : []).find((c) => String(c?.stableKey ?? '').startsWith('ecom:step:')) ?? null;
}

/** The pages /summary sent (its 10 most active), ranked by people, then by visits started there. */
export function pagesByPeople(pages) {
  return [...(Array.isArray(pages) ? pages : [])].sort(
    (a, b) => (b.visitors ?? 0) - (a.visitors ?? 0) || (b.sessions ?? 0) - (a.sessions ?? 0) || String(a.path).localeCompare(String(b.path)),
  );
}

/**
 * The top three countries and everyone else, as whole shares of all sightings.
 * A person seen from two countries counts in both, so the shares are of
 * sightings, not of people — the card says so.
 */
export function topCountries(countries, sightings) {
  const tot = Number(sightings) || 0;
  if (tot <= 0) return [];
  const top = [...(Array.isArray(countries) ? countries : [])].sort((a, b) => b.value - a.value).slice(0, 3);
  const row = (key, name, n) => ({ key, name, n, share: wholePct(n / tot), ratio: n / tot });
  const rows = top.map((c) => row(c.label, countryName(c.label), c.value));
  const rest = tot - top.reduce((s, c) => s + c.value, 0);
  return rest > 0 ? [...rows, row('other', 'Other', rest)] : rows;
}
