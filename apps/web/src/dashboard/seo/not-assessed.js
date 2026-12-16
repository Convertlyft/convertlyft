import { copyFor, rendersInRoom } from './copy-table';
import { PILLAR_NAMES, PILLAR_ORDER } from './score-view';

/**
 * WHAT THIS CRAWL COULD NOT ASSESS, AND WHY (crawler S22).
 *
 * The findings are only what is WRONG. A check that never looked produces no
 * finding either, so a room built on findings alone shows "no problem with
 * your sitemap" on a crawl that never read one. This is the other half: every
 * proven check the crawl could not run, named, with the crawler's reason.
 *
 * THE LIST IS THE CRAWLER'S. Its score already names, per pillar, the
 * verified checks that did not run (`checks.notRun`), decided where it
 * decides what ran — and sends a reason code beside each (`notRunReasons`,
 * crawler S22). This file adds the words and nothing else: no check is
 * guessed into the list or out of it, and a pillar the crawler gave no score
 * is said in the crawler's own words (`display`), the same string the score
 * card prints.
 *
 * THE FOUR SCORED PILLARS ONLY, and the screen says so: the agent checks are
 * outside the score, and outside this list.
 *
 * THE SAME TWO GATES AS EVERY FINDING. A check is named only when the copy
 * table has reviewed words for it and the build verdict proved it; anything
 * else is counted, never printed under its internal id. And the checks that
 * are not proven yet are counted per pillar too: they are not shown on any
 * crawl, so their silence would otherwise read as a pass as well.
 */

/**
 * [removed when published: a note that named a real site or a private business detail]
 * NOT_RUN_CODES), in the room's words; its `unknown` is UNSAID. A code this
 * build does not know reads as UNSAID too, never as the code — and the test
 * holds these keys to the crawler's whole set, carried in the card fixture.
 */
export const NOT_RUN_WORDS = Object.freeze({
  'no-page-answered':
    'no page on this crawl had anything for it to check (a site with no page of that kind), or the crawler could not look',
  'no-sitemap-read': 'no sitemap was found and read on this crawl',
  'sitemap-not-looked-for': 'this crawl did not look for a sitemap',
  'robots-not-audited': 'the robots.txt file was not read on this crawl',
  'archive-not-read': 'the public web archive the crawler compares your sitemap with was not read on this crawl',
  'links-not-checked': 'the links on your pages were not followed up on this crawl',
  'not-found-probe-off': 'the crawler did not ask your site for a page that does not exist, to see how it answers',
  'resources-not-fetched': 'the files each page loads (images, scripts, styles) were not fetched on this crawl',
  'robots-not-honoured': 'this crawl did not apply your robots.txt rules to the pages it read',
  'pages-not-rendered': 'no page was loaded in a browser on this crawl, so nothing scripts change could be compared',
});
export const UNSAID = 'the crawler did not say why';

/**
 * The list, pillar by pillar, or null for a crawl with no score — a crawler
 * from before the score, or one not finished — which the screen says rather
 * than showing an empty list that reads as "everything ran".
 */
export function notAssessed(score, crawler) {
  if (!score || typeof score !== 'object' || !score.pillars || typeof score.pillars !== 'object') return null;
  const pillars = PILLAR_ORDER.map((code) => {
    const p = score.pillars[code] ?? {};
    const checks = p.checks ?? {};
    const state = String(p.state ?? 'not-assessed');
    const base = {
      code,
      name: PILLAR_NAMES[code],
      state,
      // The crawler's own string for a pillar it could not assess.
      display: typeof p.display === 'string' && p.display !== '' ? p.display : 'Not assessed',
      unverified: Number(checks.unverified ?? 0),
    };
    // A PILLAR WITH NO SCORE STILL LISTS ITS CHECKS. "Not assessed" there is
    // about the NUMBER (a failed login, too few documents): checks in it may
    // have run and found things, which the cards above show, so the pillar is
    // said to be unscored and its not-run checks are listed like any other's.
    const reasons = checks.notRunReasons && typeof checks.notRunReasons === 'object' ? checks.notRunReasons : {};
    const items = [];
    let unnamed = 0;
    for (const raw of Array.isArray(checks.notRun) ? checks.notRun : []) {
      const id = String(raw ?? '');
      const copy = id ? copyFor(id) : undefined;
      if (!copy || !rendersInRoom(id, crawler)) { unnamed += 1; continue; }
      const code = typeof reasons[id] === 'string' ? reasons[id] : null;
      items.push({ id, title: copy.title, reason: (code && Object.hasOwn(NOT_RUN_WORDS, code)) ? NOT_RUN_WORDS[code] : UNSAID });
    }
    return { ...base, items, unnamed };
  });
  return { pillars };
}

/**
 * One pillar's named checks grouped by reason, the reason first: thirty AMP
 * checks read as one sentence and a list of names, not thirty sentences. The
 * groups keep the crawler's order of first appearance; titles sort by name.
 */
export function byReason(items) {
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.reason)) groups.set(item.reason, []);
    groups.get(item.reason).push(item);
  }
  return [...groups].map(([reason, list]) => ({
    reason,
    items: [...list].sort((a, b) => String(a.title).localeCompare(String(b.title))),
  }));
}
