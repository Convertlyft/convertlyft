// SEO room rebuild (PRD 2026-10-07) — flow engine step 3: competitors.
// Scored from the SERPs rank tracking already buys, on MONEY keywords only.
// Labels, not a blocklist: authority (gov/edu/encyclopedia), directory (seeded
// [removed when published: a note that named a real site or a private business detail]
// local (map pack, own lane). Pure: no I/O.
import { norm, hostOf } from './seo-flow-text.mjs';

export const DIRECTORY_WORKSPACES = 5;
export const MIN_SHARED = 3;
export const MIN_SHARE = 0.2;
// Backlog 62: one shared money keyword is a coincidence, never a rival, whatever share of a small set it is.
export const MIN_AUTO_SHARED = 2;
export const AUTO_INCLUDE = 3;
export const DISMISS_DAYS = 180;
/** CVL-482 1.5: owner-words.ts SEO_ROOM.addedNotSeen (pinned by seo-competitor-added.test.ts), the reason a pinned site
 *  no check has seen carries; the reads and screens show it instead of a score. */
export const ADDED_NOT_SEEN = 'Added, not seen in your checked searches yet';

// Seeded directory list (in code, per the PRD). Ubiquitous listing / social / Q&A / marketplace sites.
export const DIRECTORY_SEED = new Set([
  'yelp.com', 'yellowpages.com', 'yellowpages.ae', 'yellowpages-uae.com', 'facebook.com', 'instagram.com', 'linkedin.com',
  'youtube.com', 'x.com', 'twitter.com', 'tiktok.com', 'pinterest.com', 'reddit.com', 'quora.com', 'tripadvisor.com',
  'amazon.com', 'amazon.ae', 'noon.com', 'ebay.com', 'trustpilot.com', 'glassdoor.com', 'indeed.com', 'bayt.com',
  'dubizzle.com', 'justdial.com', 'google.com', 'maps.google.com', 'apple.com', 'medium.com', 'wikihow.com',
  'foursquare.com', 'yell.com', 'bbb.org', 'angi.com', 'thumbtack.com', 'clutch.co', 'goodfirms.co', 'bing.com',
  // CVL-621 #3: code hosts and software directories rank on a SaaS's searches by hosting or listing it, not by selling
  // the same thing (github.com was auto-used as a rival on 2026-10-26: 6 shared money keywords). Shown, never auto-used.
  'github.com', 'gitlab.com', 'bitbucket.org', 'npmjs.com', 'pypi.org', 'stackoverflow.com', 'stackexchange.com',
  'producthunt.com', 'g2.com', 'capterra.com', 'getapp.com', 'softwareadvice.com', 'sourceforge.net', 'alternativeto.net',
  'saasworthy.com', 'wordpress.org', 'dev.to', 'substack.com',
]);
const ENCYCLOPEDIAS = new Set(['wikipedia.org', 'britannica.com', 'wikidata.org', 'wiktionary.org', 'investopedia.com']);
// Backlog 62: publications rank on a business's searches by writing about them;
// they are not selling the same thing. Seeded like the directories, plus any
// blog./news. host. They land in the authority lane: shown, never auto-used.
export const PUBLISHER_SEED = new Set([
  'searchengineland.com', 'searchenginejournal.com', 'searchengineroundtable.com', 'cxl.com', 'backlinko.com',
  'forbes.com', 'entrepreneur.com', 'inc.com', 'businessinsider.com', 'techcrunch.com', 'wired.com', 'theverge.com',
  'nytimes.com', 'wsj.com', 'theguardian.com', 'bbc.com', 'bbc.co.uk', 'cnn.com', 'reuters.com', 'hbr.org',
  'khaleejtimes.com', 'gulfnews.com', 'thenationalnews.com',
]);
const PUBLISHER_HOST = /^(blog|blogs|news|magazine)\./;
// CVL-463 (#22): specs, standards and documentation rank on a product's searches by describing it, not by selling it
// [removed when published: a note that named a real site or a private business detail]
// like the encyclopedias: shown, never auto-used. A docs./developer. host is reference even on a rival's own domain.
const REFERENCE_SEED = new Set(['w3.org', 'whatwg.org', 'ietf.org', 'github.io', 'readthedocs.io', 'gitbook.io', 'mozilla.org', 'web.dev', 'schema.org']);
const REFERENCE_HOST = /^(docs|developer|developers)\./;

const AUTHORITY_TLD = /(^|\.)(gov|edu|mil|int)(\.[a-z]{2})?$|(^|\.)(ac|gob|go|govt)\.[a-z]{2}$/;

function baseOf(host) {
  const parts = host.split('.');
  return parts.length > 2 ? parts.slice(-2).join('.') : host;
}

/** 'authority' | 'directory' | 'business' for one domain. */
export function labelDomain(domain, directoryCounts = {}) {
  const host = hostOf(domain);
  if (AUTHORITY_TLD.test(host) || ENCYCLOPEDIAS.has(host) || ENCYCLOPEDIAS.has(baseOf(host))) return 'authority';
  if (PUBLISHER_SEED.has(host) || PUBLISHER_SEED.has(baseOf(host)) || PUBLISHER_HOST.test(host)) return 'authority';
  if (REFERENCE_SEED.has(host) || REFERENCE_SEED.has(baseOf(host)) || REFERENCE_HOST.test(host)) return 'authority';
  if (DIRECTORY_SEED.has(host) || DIRECTORY_SEED.has(baseOf(host))) return 'directory';
  if ((directoryCounts[host] ?? 0) >= DIRECTORY_WORKSPACES) return 'directory';
  return 'business';
}

/** Position weight table (PRD). Local-pack 1–3 uses the same 1–3 weights. */
export function positionWeight(pos) {
  const p = Number(pos);
  if (!Number.isFinite(p) || p < 1) return 0;
  if (p === 1) return 1;
  if (p === 2) return 0.8;
  if (p === 3) return 0.7;
  if (p <= 5) return 0.5;
  if (p <= 10) return 0.3;
  if (p <= 20) return 0.1;
  return 0;
}

const day = 86400000;

/**
 * @param {object} input
 * @param {{keyword,volume,money,gscImpressions?}[]} input.keywords from keywordsForSite (only money ones count)
 * @param {{keyword,domain,position,type:'organic'|'local',checkedOn}[]} input.sightings
 * @param {string} input.ownDomain
 * @param {Record<string,number>} input.directoryCounts domain → distinct workspace count (aggregate)
 * @param {{domain,state:'pinned'|'dismissed',dismissUntil?,dismissBaselineShared?}[]} input.states owner choices
 * @param {Date} input.now
 * @param {number} [input.autoSlots] how many automatic picks this site may take (CVL-482 1.4: what the account's
 *   competitors allowance leaves after pins, seo-allowances competitorAutoSlots); AUTO_INCLUDE when nothing is gated
 * @returns {{ rows: object[], used: string[], ofMoney: number }}
 */
export function scoreCompetitors(input) {
  const money = new Map();
  for (const k of input.keywords ?? []) if (k.money) money.set(norm(k.keyword), k);
  const ofMoney = money.size;
  const own = hostOf(input.ownDomain);
  const states = new Map((input.states ?? []).map((s) => [hostOf(s.domain), s]));
  const now = input.now instanceof Date ? input.now : new Date(input.now ?? Date.now());

  // Best position per (lane, domain, keyword).
  const acc = new Map();
  for (const s of input.sightings ?? []) {
    const k = norm(s.keyword);
    const kw = money.get(k);
    if (!kw) continue;
    const domain = hostOf(s.domain);
    if (!domain || domain === own || domain.endsWith(`.${own}`)) continue;
    const local = s.type === 'local';
    const key = `${local ? 'L' : 'O'}|${domain}`;
    const a = acc.get(key) ?? { domain, local, best: new Map(), lastSeen: null };
    const prev = a.best.get(k);
    if (prev == null || s.position < prev) a.best.set(k, s.position);
    if (s.checkedOn && (!a.lastSeen || s.checkedOn > a.lastSeen)) a.lastSeen = s.checkedOn;
    acc.set(key, a);
  }

  const rows = [];
  for (const a of acc.values()) {
    let score = 0;
    let anyVolume = false;
    let impressionScore = 0;
    let top3 = 0;
    let posSum = 0;
    for (const [k, pos] of a.best) {
      const kw = money.get(k);
      const w = positionWeight(pos);
      const v = typeof kw.volume === 'number' && kw.volume > 0 ? kw.volume : null;
      if (v != null) { score += v * w; anyVolume = true; }
      impressionScore += (Number(kw.gscImpressions) || 0) * w;
      if (pos <= 3) top3++;
      posSum += pos;
    }
    const shared = a.best.size;
    const label = a.local ? 'local' : labelDomain(a.domain, input.directoryCounts);
    const qualifies = shared >= MIN_AUTO_SHARED && (shared >= MIN_SHARED || (ofMoney > 0 && shared / ofMoney >= MIN_SHARE));
    rows.push({
      domain: a.domain,
      lane: label,
      label,
      score: anyVolume ? Math.round(score * 10) / 10 : null,
      impressionScore,
      sharedMoney: shared,
      ofMoney,
      top3,
      avgPosition: shared ? Math.round((posSum / shared) * 10) / 10 : null,
      lastSeen: a.lastSeen,
      qualifies,
      reason: `ranks on ${shared} of your ${ofMoney} money keywords, top 3 on ${top3}`,
      state: 'none',
      dismissUntil: null,
    });
  }

  // Rank: score desc (no-volume after), then impressions, then shared count.
  rows.sort((x, y) =>
    (y.score ?? -1) - (x.score ?? -1) || y.impressionScore - x.impressionScore || y.sharedMoney - x.sharedMoney || x.domain.localeCompare(y.domain));

  const slots = Number.isFinite(input.autoSlots) ? Math.max(0, input.autoSlots) : AUTO_INCLUDE;
  const used = [];
  let auto = 0;
  for (const r of rows) {
    const st = states.get(r.domain);
    if (st?.state === 'dismissed') {
      const until = st.dismissUntil ? new Date(st.dismissUntil) : new Date(now.getTime() + DISMISS_DAYS * day);
      // CVL-621: hidden until the date the owner was shown ("Hidden until …"), however many keywords it gains meanwhile.
      if (now < until) { r.state = 'dismissed'; r.dismissUntil = until.toISOString(); continue; }
    }
    if (r.lane !== 'business') { if (st?.state === 'pinned' && r.lane !== 'authority') { r.state = 'pinned'; } continue; }
    if (st?.state === 'pinned') { r.state = 'pinned'; used.push(r.domain); continue; }
    if (r.qualifies && auto < slots) { r.state = 'auto'; used.push(r.domain); auto++; }
  }
  // Pinned domains with no sighting yet still count as used (owner choice), and keep a placeholder row so they stay on
  // every competitor view (CVL-482 1.5). A pin seen in another lane already has its row.
  for (const [d, st] of states) {
    if (st.state !== 'pinned' || rows.some((r) => r.domain === d && r.lane === 'business') || labelDomain(d, input.directoryCounts) === 'authority') continue;
    used.push(d);
    if (!rows.some((r) => r.domain === d)) {
      rows.push({ domain: d, lane: 'business', label: 'business', score: null, impressionScore: 0, sharedMoney: 0, ofMoney, top3: 0, avgPosition: null,
        lastSeen: null, qualifies: false, reason: ADDED_NOT_SEEN, state: 'pinned', dismissUntil: null });
    }
  }
  return { rows, used: [...new Set(used)], ofMoney };
}

/**
 * CVL-482 1.3 (owner Q3): after the judge demotes automatic picks (seo-flow-relevant judgeRivals), the next qualifying
 * business sites take their places in the same run, so the automatic slots stay full. Rows keep scoreCompetitors' order;
 * a hidden (dismissed) or pinned row is never touched. Mutates `scored`; returns how many were added.
 * @param {{ rows: { domain: string, lane: string, qualifies: boolean, state: string }[], used: string[] }} scored
 * @param {number} [slots]
 */
export function refillAuto(scored, slots = AUTO_INCLUDE) {
  let auto = scored.rows.filter((r) => r.state === 'auto').length;
  const used = new Set(scored.used);
  let added = 0;
  for (const r of scored.rows) {
    if (auto >= slots) break;
    if (r.lane !== 'business' || !r.qualifies || r.state !== 'none' || used.has(r.domain)) continue;
    r.state = 'auto';
    used.add(r.domain);
    auto += 1;
    added += 1;
  }
  scored.used = [...used];
  return added;
}
