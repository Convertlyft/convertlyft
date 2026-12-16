/**
 * LINK GAP — WHAT THE SCREEN SAYS (SEO wave 2 R4, then wave 4 unit A).
 * Moved out of authority-view.js whole when wave 4 added the spam filter.
 *
 * `state`: 'unread', 'no-rivals', 'never', 'old-way' (asked before U6: its
 * empty answer is not a reading), 'empty' (asked the documented way, nothing
 * back), 'rows'. The all-clear sentence does not exist here: an empty answer
 * is the data source's answer on that day, never proof.
 *
 * THE SPAM FILTER (SEO-BENCHMARK gap 1). Since 0227 every check keeps each
 * site's spam score and rank from the reply it already bought. The filter is
 * ON by default and hides a site whose score is above the data source's own
 * "low" band. Its documented meaning (DataForSEO Help Center, "What is Spam
 * Score and how is it calculated?",
 * https://dataforseo.com/help-center/what-is-spam-score-and-how-is-it-calculated):
 * "A score of 0%-30% is considered a low Spam Score. A score of 31%-60% is
 * considered a medium Spam Score. A score of 61%-100% is considered a high
 * Spam Score." So a site passes only at 30 or under.
 *
 * ONLY A SITE THAT PASSED IS CALLED A GOOD PLACE TO ASK. A site with no score
 * is not clean: it is shown, marked "no spam score", and never called good.
 * A check stored before 0227 has no score on any row; it says so.
 *
 * Pure, so every sentence is tested without a browser
 * (tests/seo-w4-link-gap-spam.test.ts, seo-honesty.test.ts).
 */
import { full, hostOf, shortDay } from './authority-view';
import { LOW_SPAM_MAX } from '../../../seo-link-gap-shown.mjs';

/** The most rivals one link-gap check compares (MAX_INTERSECTION_TARGETS). */
export const LINK_GAP_MAX_RIVALS = 20;
/** The top of the data source's documented "low" spam band (see the header); one number with the MCP read (CVL-621). */
export { LOW_SPAM_MAX };

const plural = (n, one, many) => (n === 1 ? one : many);
const known = (v) => typeof v === 'number' && Number.isFinite(v);

/** The Link gap screen's heading line. */
export const LINK_GAP_SUBTITLE = 'Sites that link to your rivals but not to you. Sites our data source scores as likely spam are hidden unless you show them.';

/** A check stored before 0227: no row has a score, and the screen says so. */
const NOT_SCORED = 'This check was bought before we kept a spam score with each site, so we can’t tell good sites from spam on it: '
  + 'the list can include link farms and link shorteners that are no use to ask. Look at a site before you ask it for a link. '
  + 'A new check keeps each site’s spam score, at the same price.';

/** passed · unscored · spam, from one row's stored score. */
export function spamVerdict(spam) {
  if (!known(spam)) return 'unscored';
  return spam <= LOW_SPAM_MAX ? 'passed' : 'spam';
}

const CHECK = {
  passed: () => 'Passed: a good place to ask for a link',
  unscored: () => 'No spam score: look before you ask',
  spam: (s) => `Likely spam (${full(s)} of 100)`,
};
const ORDER = { passed: 0, unscored: 1, spam: 2 };

export function linkGapView(blob, now = new Date(), { showSpam = false } = {}) {
  if (!blob) return { state: 'unread' };
  const pull = blob.linkGapPull ?? null;
  const gaps = Array.isArray(blob.linkGaps) ? blob.linkGaps : [];
  const current = Array.isArray(blob.rivals) ? blob.rivals : null;
  const snaps = Array.isArray(blob.snapshots) ? blob.snapshots : [];
  const domain = hostOf(pull?.tenantDomain) ?? hostOf(snaps[snaps.length - 1]?.target) ?? hostOf(blob.siteUrl);
  const rivals = pull ? (pull.competitors ?? []) : (current ?? []);
  const base = { domain, rivals };
  if (!pull) return { ...base, state: (current ?? []).length === 0 ? 'no-rivals' : 'never' };

  const checked = shortDay(pull.takenOn, now);
  const dropped = Array.isArray(pull.dropped) && pull.dropped.length
    ? `A check compares up to ${LINK_GAP_MAX_RIVALS} rivals. Left out this time: ${pull.dropped.join(', ')}.`
    : null;
  const asked = new Set([...(pull.competitors ?? []), ...(pull.dropped ?? [])]);
  const changed = current !== null && (current.length !== asked.size || current.some((r) => !asked.has(r)))
    ? 'You changed your rivals after this check; the next one uses the new list.'
    : null;
  const scored = pull.scoresKept === true;
  const all = gaps
    .map((g) => {
      const to = Array.isArray(g.linksTo) ? g.linksTo : [];
      const spam = scored && known(g.spam) ? g.spam : null;
      const rank = scored && known(g.rank) ? g.rank : null;
      const verdict = spamVerdict(spam);
      return {
        site: g.referringDomain,
        count: to.length,
        linksTo: to.length > 3 ? `${to.slice(0, 3).join(', ')} and ${to.length - 3} more` : to.join(', '),
        of: rivals.length,
        spam,
        rank,
        verdict,
        check: scored ? CHECK[verdict](spam) : 'No spam score: bought before we kept one',
      };
    })
    .sort((a, b) => ORDER[a.verdict] - ORDER[b.verdict]
      || b.count - a.count
      || (b.rank ?? -1) - (a.rank ?? -1)
      || String(a.site).localeCompare(String(b.site)));
  const hidden = all.filter((r) => r.verdict === 'spam').length;
  const rows = showSpam ? all : all.filter((r) => r.verdict !== 'spam');
  const header = { ...base, checked: `Checked ${checked}.`, dropped, changed, rows, scored, hidden };

  if (!pull.askedAs) {
    return {
      ...header,
      state: 'old-way',
      title: 'No list yet.',
      body: all.length === 0
        ? `The ${checked} check came back empty, and we are not counting that as “no such sites”. It asked in a way that could leave out the very sites this list is for: ones that link to your rivals but not to you. Checks asked since then ask the corrected way, so Check again now gives a real list.`
        : `The ${checked} check asked in a way that can leave sites out, so this list may be missing some. Check again now asks the corrected way.`,
    };
  }
  if (all.length === 0) {
    return {
      ...header,
      state: 'empty',
      title: 'No site found this time.',
      body: `Our data source listed no site that links to your rivals and not to you when we checked on ${checked}. That is its answer on that day, not proof that no such site exists. A check looks at up to 100 sites.`,
    };
  }
  const found = `${full(all.length)} ${plural(all.length, 'site links', 'sites link')} to your rivals and not to you.`;
  if (!scored) {
    return { ...header, state: 'rows', title: found, body: `${NOT_SCORED} A check looks at up to 100 sites.`, hiddenLine: null };
  }
  const passed = all.filter((r) => r.verdict === 'passed').length;
  const unscored = all.filter((r) => r.verdict === 'unscored').length;
  const title = passed > 0
    ? `${full(passed)} ${plural(passed, 'site passes', 'sites pass')} the spam filter: ${plural(passed, 'a good place', 'good places')} to ask for a link.`
    : 'No site passed the spam filter this time.';
  const noScore = unscored > 0
    ? ` ${full(unscored)} ${plural(unscored, 'site has', 'sites have')} no spam score, so we can’t say ${plural(unscored, 'it is', 'they are')} clean: look before you ask.`
    : '';
  return {
    ...header,
    state: 'rows',
    title,
    body: `${found} The filter hides a site when our data source scores it over ${LOW_SPAM_MAX} out of 100 for spam; it counts ${LOW_SPAM_MAX} or under as low.${noScore} A check looks at up to 100 sites.`,
    hiddenLine: hidden === 0 ? null
      : showSpam ? `${full(hidden)} likely spam ${plural(hidden, 'site is', 'sites are')} shown at the bottom.`
        : `${full(hidden)} hidden as likely spam.`,
  };
}
