import { copyFor, rendersInRoom } from './copy-table';

/**
 * THE CRAWLER'S SCORE, AS THE ROOM READS IT (crawler S21).
 *
 * The crawler computes the score — an overall with its weakest pillar, four
 * pillars (Reach, Index, Content, Experience), and a fix-first list priced in
 * points — and stores it with the formula and catalogue versions it used. This
 * file computes NOTHING: no average, no rounding of its own, no re-ranking.
 * The seam's proof is that the room's number equals the crawler's for the same
 * run, so every number the screen prints is a string the crawler wrote
 * (`display`) or one of its numbers formatted, never one derived here.
 *
 * WHAT IT DOES DECIDE is what an owner may read, with the same two gates as
 * every finding: a fix-first item is named only when its type clears the copy
 * table and the crawler build's own verdict, and otherwise it is COUNTED as
 * not shown, never printed under its internal id. (The crawler already leaves
 * every unverified type out of the score entirely.)
 */

/** CVL-793 Q2: SCAN_SCORE's measured and fullAudit (docs/GLOSSARY.md), spelled here: the white-label report loads this
 *  file and the score card, and the owner's words file names us (CVL-695). seo-score.test.ts holds them equal. */
export const MEASURED_WORDS = { measured: 'Measured: {ran} of {total} checks', fullAudit: 'Run the full audit' };

export const PILLAR_ORDER = ['reach', 'index', 'content', 'experience'];
export const PILLAR_NAMES = { reach: 'Reach', index: 'Index', content: 'Content', experience: 'Experience' };
/** What each pillar asks, in the words the formula is published in. */
export const PILLAR_QUESTIONS = {
  reach: 'Can a crawler fetch your pages?',
  index: 'Will they be indexed as the page you intended?',
  content: 'Does each page say what it is?',
  experience: 'Is it fast, usable and safe?',
};

/** How many fix-first items the card lists before it counts the rest. */
export const FIX_FIRST_SHOWN = 5;

/** A string the crawler wrote, or null: never one made up here. */
const text = (v) => (typeof v === 'string' && v.length > 0 ? v : null);

const listWords = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * THE SCORE IN ONE LINE, NEVER READ AS A FULL SCORE WHEN A PART IS MISSING
 * (SEO-BENCHMARK gap 2; owner rule 2026-10-06). The crawler's overall is the
 * average of the pillars it could score, and its `display` ("100 — weakest:
 * Reach 100") says nothing about the ones it could not. With all four in the
 * overall it is the site score; with fewer, the line names the parts it is
 * from and the ones that are missing. Every number is the crawler's own
 * string: the head of `display`, split at its dash, never recomputed.
 *
 * @param {string} display the crawler's `overall.display`
 * @param {string[] | undefined} inOverall the pillar codes in the overall (`basis.pillars`)
 * @returns {{ full: boolean | null, text: string }} `full` null when the pillars are unknown
 */
export function scoreHeadline(display, inOverall) {
  const codes = (Array.isArray(inOverall) ? inOverall : []).filter((c) => PILLAR_NAMES[c]);
  if (codes.length === 0) return { full: null, text: display };
  if (codes.length >= PILLAR_ORDER.length) return { full: true, text: display };
  const cut = display.indexOf(' — ');
  const head = cut > 0 ? display.slice(0, cut) : display;
  const tail = cut > 0 ? display.slice(cut + 3) : null;
  const rest = PILLAR_ORDER.filter((c) => !codes.includes(c)).map((c) => PILLAR_NAMES[c]);
  const missing = `couldn’t be scored on this crawl`;
  // CVL-793: the head is the one part's number only when the crawler's line says so. A capped overall (79, its
  // one part at 90) is not, so it reads like any other overall, its reason kept.
  const own = tail === null || tail === `weakest: ${PILLAR_NAMES[codes[0]]} ${head}`;
  if (codes.length === 1 && own) return { full: false, text: `${PILLAR_NAMES[codes[0]]} ${head} — the other three parts ${missing}` };
  const names = PILLAR_ORDER.filter((c) => codes.includes(c)).map((c) => PILLAR_NAMES[c]);
  return { full: false, text: `${head} from ${listWords(names)} only${tail ? ` (${tail})` : ''} — ${listWords(rest)} ${missing}` };
}

/** A past crawl's score line (the audit read's `runs[].score`), or null. */
export function runScoreText(score) {
  return typeof score?.display === 'string' ? scoreHeadline(score.display, score.basis?.pillars).text : null;
}

/**
 * The card's model, or null for a crawl with no score (a crawler from before
 * the score, or a crawl that is not done) — which the card says, rather than
 * reading as a site with no problems.
 */
export function scoreView(score, crawler) {
  if (!score || typeof score !== 'object' || typeof score.overall?.display !== 'string' || !score.pillars) return null;
  const pillars = PILLAR_ORDER.map((code) => {
    const p = score.pillars[code] ?? {};
    return {
      code,
      name: PILLAR_NAMES[code],
      question: PILLAR_QUESTIONS[code],
      state: String(p.state ?? 'not-assessed'),
      display: typeof p.display === 'string' ? p.display : 'Not assessed',
      ran: Number(p.checks?.ran ?? 0),
      total: Number(p.checks?.total ?? 0),
      // A pillar at 0 says how far below 0 its ledger went, so a fix there
      // still registers (score research H §6.1) — in the crawler's words.
      floored: p.floored === true ? text(p.deductionsDisplay) : null,
    };
  });
  // CVL-793 Q2 (owner "Go B"): how much of the formula this crawl measured, every pillar's checks together (the
  // crawler's counts, summed). Null for a score that counts none (0 of 0 included), and for a Not assessed score: the
  // crawler counts what ran whatever its gate says, and such a crawl measured nothing (the Lead's review of PR 2303).
  const counted = PILLAR_ORDER.some((code) => score.pillars[code]?.checks && typeof score.pillars[code].checks === 'object');
  const sums = { ran: pillars.reduce((n, p) => n + p.ran, 0), total: pillars.reduce((n, p) => n + p.total, 0) };
  const measured = counted && sums.total > 0 && score.overall.state !== 'not-assessed' ? sums : null;
  const named = [];
  let unnamed = 0;
  for (const line of Array.isArray(score.fixFirst) ? score.fixFirst : []) {
    const id = String(line?.issueId ?? '');
    const copy = id ? copyFor(id) : undefined;
    if (!copy || !rendersInRoom(id, crawler)) { unnamed += 1; continue; }
    named.push({
      id,
      title: copy.title,
      pillar: PILLAR_NAMES[line.pillar] ?? null,
      points: text(line.pointsDisplay),
      pillarPoints: text(line.pillarPointsDisplay),
      deduction: text(line.deductionDisplay),
      inOverall: Number(line.points) > 0,
      // Fixing it alone recovers nothing: its pillar is at 0 with more against
      // it than this one item (the crawler's own pillar points say so).
      floored: !(Number(line.pillarPoints) > 0),
      pagesAffected: Number(line.pagesAffected ?? 0),
      pagesMeasured: Number(line.pagesMeasured ?? 0),
      siteLevel: line.siteLevel === true,
      template: line.template === true,
      indicative: line.indicative === true,
      unconfirmed: line.unconfirmed === true,
      recheck: line.recheck && typeof line.recheck === 'object' ? text(line.recheck.reason) : null,
    });
  }
  const inOverall = Array.isArray(score.basis?.pillars)
    ? score.basis.pillars
    : pillars.filter((p) => p.state === 'scored').map((p) => p.code);
  return {
    display: score.overall.display,
    headline: scoreHeadline(score.overall.display, inOverall),
    state: String(score.overall.state ?? 'not-assessed'),
    pillarsInOverall: Number(score.overall.pillarsInOverall ?? 0),
    // CVL-793: the overall held at a cap for too few pages ({ pages, at }), or null.
    capped: score.overall.capped && typeof score.overall.capped === 'object' ? score.overall.capped : null,
    measured,
    clicks: score.importance === 'crawl+gsc',
    formula: String(score.formula ?? ''),
    catalogue: String(score.catalogue ?? ''),
    // The numbers the explainer prints, as the crawler published them with
    // this score: a formula with other caps prints other numbers.
    published: score.published && typeof score.published === 'object' ? score.published : null,
    pillars,
    fixFirst: named.slice(0, FIX_FIRST_SHOWN),
    moreFixes: Math.max(0, named.length - FIX_FIRST_SHOWN) + unnamed,
    // Muted types: excluded from the score and still priced. None exist yet.
    excluded: (Array.isArray(score.excluded) ? score.excluded : []).length,
  };
}

/** The words for a basis field that differs between two crawls. A field
 *  this list does not know still breaks the line, in general words. */
const BREAK_WORDS = {
  // CVL-444 S22: pillar-ledger-2 re-prices what the checks proved (D21); the owner's words for it.
  formula: 'scored with updated checks',
  catalogue: 'the set of checks changed',
  verified: 'the set of checks changed',
  pageCap: 'the page limit changed',
  google: 'Search Console clicks were used for one and not the other',
  gscSeeded: 'Search Console suggested pages to one crawl and not the other',
  scope: 'one covered only part of the site',
  pillars: 'a different set of pillars made up the overall',
};
const OTHER = 'the way it was scored changed';

/**
 * Past audits with each crawl's OWN score beside it, newest first, and a
 * visible break before a scored crawl whose basis differs from the newer
 * scored crawl above it — unscored crawls in between (failed, running, from
 * before the score) neither join nor hide a break. Every field of the
 * crawler's basis is compared, so a field it adds later breaks the line here
 * with no change to this file. Never a difference between two scores: each
 * crawl's dated value stands alone.
 */
export function scoreTrend(runs) {
  const rows = (Array.isArray(runs) ? runs : []).map((r) => ({
    id: r?.id,
    display: runScoreText(r?.score),
    basis: r?.score?.basis && typeof r.score.basis === 'object' ? r.score.basis : null,
    breakBefore: [],
  }));
  let newer = null;
  for (const row of rows) {
    if (!row.basis) continue;
    if (newer) {
      const keys = new Set([...Object.keys(newer), ...Object.keys(row.basis)]);
      const words = [...keys]
        .filter((k) => JSON.stringify(newer[k] ?? null) !== JSON.stringify(row.basis[k] ?? null))
        .map((k) => BREAK_WORDS[k] ?? OTHER);
      row.breakBefore = [...new Set(words)];
    }
    newer = row.basis;
  }
  return rows;
}
