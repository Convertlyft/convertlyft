/**
 * THE AUTHORITY AREA'S VIEW MODEL (SEO wave 2, R4): what Backlinks, Link gap
 * and AI visibility say, built from the blobs GET /seo/backlinks and GET
 * /seo/ai already return. Pure, so every sentence is tested without a browser.
 *
 * WHY THIS FILE AND NOT A NEW ONE. S31 wrote the first version as a contract
 * nobody rendered: tiles-and-a-table for three sections, with a link-gap empty
 * line ("Nothing links to a rival that does not also link to you — which is a
 * good reading") that was exactly the false all-clear U6 had to remove. R4
 * decided to USE the file rather than delete it: it now holds the screens'
 * real wording, and the S31 parts that were right stay — the zero rule and
 * the link to My site › Site audit › AI agents.
 *
 * THE ZERO RULE. A check that failed, a check that has not run and a check that
 * came back empty are three different facts. `null` renders an em dash with
 * its reason; `0` is a finding and is only ever printed when a check answered.
 *
 * ONE DATE PER VIEW, and it is the day WE checked: the data source states no
 * crawl date of its own. "Sep 27", with the year only when it is not this one.
 *
 * WORDS. "sites linking to you", "links", "check", "rivals", "our data source".
 * Never the vendor's name, never "provider", "pull", "referring domains".
 */

/** Days between checks before a change may be stated: the backlinks index's
 *  own refresh (BACKLINKS_CADENCE_DAYS, apps/web/lib/dataforseo-backlinks.ts). */
export const CHANGE_AFTER_DAYS = 28;
/** A chart needs a history: none is drawn before this many checks. */
export const CHART_FROM_CHECKS = 3;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * ONE AT A TIME (scale review): a paid press whose handler is still running
 * ignores a second call, so a double click on the confirm posts once. The
 * server refuses a second press too; this keeps the second request from
 * leaving the page at all.
 */
export function oneAtATime(fn) {
  let running = null;
  return (...args) => {
    if (running) return running;
    let started;
    try {
      started = Promise.resolve(fn(...args));
    } catch (error) {
      started = Promise.reject(error);
    }
    running = started.finally(() => { running = null; });
    return running;
  };
}

/** A number we can prove, or null. Never a coerced 0. */
export function counted(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/** "2026-09-27" → "Sep 27"; another year → "Sep 14, 2022". Null for anything else. */
export function shortDay(iso, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!MONTHS[mo - 1]) return null;
  return `${MONTHS[mo - 1]} ${d}${y === now.getUTCFullYear() ? '' : `, ${y}`}`;
}

/** Whole days from one stored date to another, or null. */
export function daysBetween(from, to) {
  const a = Date.parse(`${String(from).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(to).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(a) || Number.isNaN(b) ? null : Math.round((b - a) / 86_400_000);
}

/** A stored date plus N days, as YYYY-MM-DD. */
export function addDays(iso, days) {
  const t = Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(t) ? null : new Date(t + days * 86_400_000).toISOString().slice(0, 10);
}

/* [removed when published: a note that named a real site or a private business detail] */
export function hostOf(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return null;
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/* [removed when published: a note that named a real site or a private business detail] */
export const full = (n) => Number(n).toLocaleString('en-US');

/** Compact for a tile value only (150.2K), with the full number kept for the title. */
export function compact(n) {
  const v = counted(n);
  if (v === null) return null;
  return Math.abs(v) < 10_000 ? full(v) : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
}

const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * The earlier check a change is measured against: the NEWEST one at least
 * CHANGE_AFTER_DAYS older than the latest. A "Check again now" pressed a week
 * after the monthly check must not erase the comparison, and two checks a week
 * apart show the index's timing, not the site.
 */
export function comparedWith(snapshots) {
  const snaps = Array.isArray(snapshots) ? snapshots : [];
  const latest = snaps[snaps.length - 1];
  if (!latest) return null;
  for (let i = snaps.length - 2; i >= 0; i -= 1) {
    const gap = daysBetween(snaps[i].takenOn, latest.takenOn);
    if (gap !== null && gap >= CHANGE_AFTER_DAYS) return snaps[i];
  }
  return null;
}

/** "▲ 55 since Aug 23", "▼ 3 since …", "no change since …"; null without a comparable check. */
function changeCaption(now, then, since, today) {
  const a = counted(now);
  const b = counted(then);
  if (a === null || b === null || !since) return null;
  const d = a - b;
  const when = shortDay(since, today);
  if (d === 0) return `no change since ${when}`;
  return `${d > 0 ? '▲' : '▼'} ${full(Math.abs(d))} since ${when}`;
}

/**
 * BACKLINKS. `state`: 'unread' (no blob), 'needs-tracking' (never checked and
 * no tracked address to check), 'never' (never checked), 'checked'.
 */
export function backlinksView(blob, now = new Date()) {
  if (!blob) return { state: 'unread' };
  const snaps = Array.isArray(blob.snapshots) ? blob.snapshots : [];
  const latest = snaps[snaps.length - 1] ?? null;
  const domain = hostOf(latest?.target) ?? hostOf(blob.siteUrl);
  if (!latest) return { state: blob.rankTracked === false ? 'needs-tracking' : 'never', domain };
  const sites = counted(latest.referringDomains);
  const links = counted(latest.backlinks);
  const broken = counted(latest.brokenBacklinks);
  const earlier = comparedWith(snaps);
  const checked = shortDay(latest.takenOn, now);

  let verdict;
  if (sites === 0) {
    verdict = `We found no other site linking to ${domain} when we checked on ${checked}.`;
  } else {
    verdict = `${full(sites)} ${plural(sites, 'site links', 'sites link')} to ${domain}, with ${links === null ? 'an unknown number of' : full(links)} ${plural(links, 'link', 'links')} between them.`;
    if (earlier && counted(earlier.referringDomains) !== null) {
      const d = sites - counted(earlier.referringDomains);
      const when = shortDay(earlier.takenOn, now);
      verdict += d === 0
        ? ` That is the same number of sites as on ${when}.`
        : ` That is ${full(Math.abs(d))} ${d > 0 ? 'more' : 'fewer'} ${plural(Math.abs(d), 'site', 'sites')} than on ${when}.`;
    } else if (snaps.length === 1) {
      verdict += ' This is the first check, so there is nothing to compare with yet.';
    }
  }
  const next = blob.rankTracked ? ` The next monthly check is due on or after ${shortDay(addDays(latest.takenOn, CHANGE_AFTER_DAYS), now)}.` : '';
  const limit =
    `Checked ${checked}.${next} These counts come from our data source's own crawl of the web, ` +
    'not from Google, so Google may know of more or fewer.';

  const tile = (key, label, value, caption, extra = {}) => ({
    key, label, value: compact(value), title: counted(value) === null ? null : full(value),
    caption: counted(value) === null ? 'not in this check' : caption, ...extra,
  });
  const tiles = [
    tile('sites', 'Sites linking to you', sites, changeCaption(sites, earlier?.referringDomains, earlier?.takenOn, now)),
    tile('links', 'Links', links, changeCaption(links, earlier?.backlinks, earlier?.takenOn, now)),
    tile('broken', 'Broken links to you', broken,
      broken > 0
        ? 'links that land on a page of yours that no longer answers; which pages is not read yet'
        : 'links that land on a page of yours that no longer answers',
      { broken: broken !== null && broken > 0 }),
  ];

  const main = counted(latest.referringMainDomains);
  const pages = counted(latest.referringPages);
  const first = shortDay(latest.firstSeen, now);
  const summary = [
    main !== null ? `${full(main)} main ${plural(main, 'site', 'sites')}` : null,
    pages !== null ? `${full(pages)} linking ${plural(pages, 'page', 'pages')}` : null,
    first ? `first link seen ${first}` : null,
  ].filter(Boolean);
  const lines = [
    main !== null
      ? `Main sites: ${full(main)}. Addresses on the same site, like shop.example.com and blog.example.com, count once here${sites !== null && main < sites ? `, so this is a little lower than ${full(sites)}` : ''}.`
      : null,
    pages !== null ? `Pages that link to you: ${full(pages)}.` : null,
    first ? `Our data source first saw a link to ${domain} on ${first}.` : null,
  ].filter(Boolean);

  const chart = snaps.length >= CHART_FROM_CHECKS
    ? snaps.map((s) => ({ day: shortDay(s.takenOn, now), sites: counted(s.referringDomains) }))
    : null;

  return {
    state: 'checked', domain, verdict, limit, tiles,
    fold: summary.length ? { summary: `More about these counts: ${summary.join(' · ')}`, lines } : null,
    chart, takenOn: latest.takenOn, total: sites,
  };
}

// LINK GAP: its view model lives in link-gap-view.js (wave 4, unit A).

/**
 * AI VISIBILITY. `state`: 'unread', 'never', 'empty-check' (the newest check
 * came back with no answers at all — U10: that is not "answers that did not
 * name you"), 'answers'. Every figure is from the NEWEST check only.
 */
export function aiView(blob, now = new Date()) {
  if (!blob) return { state: 'unread' };
  const pull = blob.latestPull ?? null;
  const domain = hostOf(pull?.query) ?? pull?.query ?? hostOf(blob.siteUrl);
  if (!pull) return { state: 'never', domain };
  const mentions = Array.isArray(blob.mentions) ? blob.mentions : [];
  const named = mentions.filter((m) => m?.mentioned === true).length;
  const checked = shortDay(pull.takenOn, now);
  const history = (Array.isArray(blob.history) ? blob.history : [])
    .map((h) => {
      const total = counted(h.total) ?? 0;
      const yes = counted(h.mentioned) ?? 0;
      return {
        key: h.pullId ?? h.takenOn,
        day: shortDay(h.takenOn, now),
        line: total === 0
          ? 'no answers came back'
          : `${full(total)} ${plural(total, 'answer', 'answers')}, ${full(yes)} ${plural(yes, 'names', 'name')} you`,
      };
    })
    .reverse();
  const caveat =
    "Our data source searches answers that AI assistants gave to questions it asks them. We do not ask your customers' own questions";
  const tile = {
    label: 'Answers that name you',
    value: named,
    caption: mentions.length === 0 ? `the ${checked} check found no answers at all` : `of ${full(mentions.length)} ${plural(mentions.length, 'answer', 'answers')} in the ${checked} check`,
  };
  if (mentions.length === 0) {
    return {
      state: 'empty-check', domain, tile, history,
      verdict: `The check on ${checked} came back with no answers about ${pull.query}.`,
      limit: `That does not show that AI assistants never name you. ${caveat}, and this check found none about your site.`,
    };
  }
  const answers = mentions.map((m, i) => {
    const sources = (Array.isArray(m.sources) ? m.sources : []).map((s) => s?.domain ?? hostOf(s?.url)).filter(Boolean);
    return {
      key: `${m.platform}-${i}`,
      names: m.mentioned === true,
      assistant: m.platform ?? 'unknown',
      question: m.question ?? null,
      excerpt: m.answerExcerpt ?? null,
      cites: sources.length > 3 ? `Cites ${sources.slice(0, 3).join(', ')} and ${sources.length - 3} more` : sources.length ? `Cites ${sources.join(', ')}` : null,
    };
  });
  return {
    state: 'answers', domain, tile, history, answers,
    verdict: named === 0
      ? `None of the ${full(mentions.length)} AI ${plural(mentions.length, 'answer', 'answers')} we found names ${domain}.`
      : `${full(named)} of the ${full(mentions.length)} AI ${plural(mentions.length, 'answer', 'answers')} we found ${plural(named, 'names', 'name')} ${domain}.`,
    limit: `Checked ${checked}. ${caveat}, so this shows what those answers say, not what every assistant says.`,
  };
}

/**
 * IT LINKS TO MY SITE › SITE AUDIT › AI AGENTS (the navigation PR's key), and the link is the point of putting them in
 * one sentence: an owner looking at "we were not named" needs to know whether
 * an assistant was ALLOWED to read the site at all, and that is a different
 * screen.
 */
export const AI_AGENTS_LINK = Object.freeze({
  area: 'site',
  view: 'ai-agents',
  label: 'See who is allowed to read this site',
  because: 'Being named starts with being readable. If an assistant is blocked from your pages, it cannot cite them.',
});
