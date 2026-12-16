// CVL-853 (owner 8 Nov, "New tool + skill") — cvl_seo_long_tail: deep research for TAIL searches, not head ones.
//
// 1 to 10 seeds in one call. Each seed is grown through two provider pulls, suggestions (searches that contain it) and
// related (depth 3: its related searches, theirs and theirs), and joined by the "People also ask" questions of the
// results pages this site already stored for a search holding the seed's words (free). Rows are merged on the search,
// each naming the seeds and pulls it came from; then filtered (min_words, default 4; max_difficulty; min_volume: a row
// with no figure is kept, never read as zero) and ranked by volume ÷ (difficulty + 1), a row without both figures last.
// this_site is where this site ranks for it in its own rank checks, never a guess.
//
// No provider import here (seo-money-boundary): the door passes in its post call, and buys only from run() through
// its gate; the reserve is every pull at its worst case.
import { researchRequest, researchRows } from './seo-research-modes.mjs';

/** Rows asked of each pull. */
export const LONG_TAIL_PULL_LIMIT = 100;
const MODES = ['suggestions', 'related'];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const keywordOf = (v) => {
  const k = String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return k && k.length <= 120 ? k : null;
};
/** A whole number in [lo, hi], `dflt` when absent, NaN when given and wrong. */
const intIn = (v, lo, hi, dflt) => {
  if (v == null) return dflt;
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : Number.NaN;
};
const wordCount = (k) => k.split(' ').filter(Boolean).length;
/** The words a stored search must hold to count as the seed's (3+ letters; a seed of short words needs them all). */
const wordsOf = (k) => k.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const seedWords = (seed) => {
  const long = wordsOf(seed).filter((w) => w.length >= 3);
  return long.length ? long : wordsOf(seed);
};
const byScore = (a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.volume ?? -1) - (a.volume ?? -1) || a.keyword.localeCompare(b.keyword);

const RANKS_NOTE = 'this_site is this site’s latest own rank check for the search in this country as of when this answer was bought (checked_on is its day): position null when it was checked and not found; this_site null when it was never checked. refresh: true buys the pulls again and reads newer checks.';

export const LONG_TAIL_TASK = {
  evidence: 'modelled', localised: true,
  note: 'Volumes and difficulty are estimates from third-party search data, not measured on the site. A "People also ask" question carries no figures: it is read from a results page this site stored. score is volume ÷ (difficulty + 1); a row without both figures has score null and sorts last.',
  question: (a) => {
    if (!Array.isArray(a.seeds)) throw new Error('seeds is a list of 1 to 10 searches, so nothing was bought.');
    const seeds = [...new Set(a.seeds.map(keywordOf).filter(Boolean))].sort();
    if (seeds.length < 1 || seeds.length > 10) throw new Error('Name 1 to 10 seeds, each at most 120 characters, so nothing was bought.');
    const q = {
      seeds,
      min_words: intIn(a.min_words, 1, 10, 4),
      max_difficulty: intIn(a.max_difficulty, 0, 100, null),
      min_volume: intIn(a.min_volume, 0, 100_000_000, null),
      limit: intIn(a.limit, 1, 200, 100),
    };
    if (Number.isNaN(q.min_words)) throw new Error('min_words is a whole number from 1 to 10, so nothing was bought.');
    if (Number.isNaN(q.max_difficulty)) throw new Error('max_difficulty is a whole number from 0 to 100, so nothing was bought.');
    if (Number.isNaN(q.min_volume)) throw new Error('min_volume is a whole number of searches a month, 0 or more, so nothing was bought.');
    if (Number.isNaN(q.limit)) throw new Error('limit is a whole number from 1 to 200, so nothing was bought.');
    return q;
  },
  reserve: (q) => q.seeds.length * MODES.length * (0.012 + 0.00012 * LONG_TAIL_PULL_LIMIT),
  async buy(ctx, q, site, { post, labsLocale }) {
    const merged = new Map();
    const add = (row, seed, from) => {
      const keyword = keywordOf(row.keyword);
      if (!keyword) return;
      const m = merged.get(keyword) ?? { keyword, volume: null, difficulty: null, cpc: null, intent: null, seeds: new Set(), from: new Set() };
      for (const f of ['volume', 'difficulty', 'cpc', 'intent']) if (m[f] == null && row[f] != null) m[f] = row[f];
      m.seeds.add(seed);
      m.from.add(from);
      merged.set(keyword, m);
    };
    let costUsd = 0;
    let lastError = null;
    const failed = [];
    let ok = 0;
    pulls: for (const seed of q.seeds) {
      for (const mode of MODES) {
        const ask = researchRequest(mode, { seed, ...labsLocale(q), limit: LONG_TAIL_PULL_LIMIT });
        try {
          const posted = await post(ask.path, [ask.task], ctx);
          costUsd += isNum(posted.costUsd) ? posted.costUsd : 0;
          ok += 1;
          for (const r of researchRows(posted.results)) add({ keyword: r.keyword, volume: r.volume, difficulty: r.kd, cpc: r.cpc, intent: r.intent }, seed, mode);
        } catch (error) {
          const charged = error?.envelope?.costUsd;
          if (isNum(charged)) costUsd += charged;
          failed.push({ seed, mode });
          lastError = error;
          if (error?.haltTenant) break pulls; // the provider refused payment: no further pull would be sold
        }
      }
    }
    if (ok === 0) {
      if (costUsd === 0) throw lastError; // run() words it (payment, contract drift, unavailable)
      return { costUsd, unreadable: true, reason: 'Every pull failed, so nothing was stored. What the provider charged was metered.' };
    }
    for (const page of await site.storedQuestions(q)) {
      const kwWords = new Set(wordsOf(keywordOf(page.keyword) ?? ''));
      for (const seed of q.seeds) {
        if (!seedWords(seed).every((w) => kwWords.has(w))) continue; // whole words: seed "seo" never takes "seoul hotels"
        for (const question of Array.isArray(page.questions) ? page.questions : []) add({ keyword: question }, seed, 'people_also_ask');
      }
    }
    const filtered_out = { too_short: 0, too_hard: 0, too_little_volume: 0 };
    const kept = [];
    for (const m of merged.values()) {
      const words = wordCount(m.keyword);
      if (words < q.min_words) filtered_out.too_short += 1;
      else if (q.max_difficulty != null && isNum(m.difficulty) && m.difficulty > q.max_difficulty) filtered_out.too_hard += 1;
      else if (q.min_volume != null && isNum(m.volume) && m.volume < q.min_volume) filtered_out.too_little_volume += 1;
      else {
        const score = isNum(m.volume) && isNum(m.difficulty) ? Math.round((m.volume / (m.difficulty + 1)) * 1000) / 1000 : null;
        kept.push({ keyword: m.keyword, words, volume: m.volume, difficulty: m.difficulty, cpc: m.cpc, intent: m.intent, score, seeds: [...m.seeds].sort(), from: [...m.from].sort() });
      }
    }
    const rows = kept.sort(byScore).slice(0, q.limit);
    const ranks = await site.ranks(rows.map((r) => r.keyword), q.location_code);
    for (const r of rows) r.this_site = ranks.get(r.keyword) ?? null;
    return {
      costUsd,
      answer: {
        rows, total: kept.length, pulls: ok, filtered_out, ranks_note: RANKS_NOTE,
        ...(failed.length ? { pulls_failed: failed, pulls_note: `${failed.length} pull(s) failed, so their searches are missing here; the rest stand.` } : {}),
      },
    };
  },
};
