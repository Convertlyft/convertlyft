import { ROOMS } from '../../../../../packages/db/src/owner-words';
// Ask: routing a typed question to the findings that can answer it.
//
// THE DETERMINISTIC LANE. This file is a match between the words an owner types
// and the rows the insight engine already wrote — no model, no fetch, no
// arithmetic. Same question, same rows, same route, forever.
//
// IT IS NO LONGER THE ONLY LANE, and the page must not claim otherwise. Since
// 2026-08-25 Ask also routes to a model on the owner-locked roster through the
// connect service, which reads the same registers and narrates over the typed
// result (apps/connect-server/lib/ask-routes.ts). This module is what answers
// when no model is configured, and what answers a question about a surface
// nobody has ever measured — a case worth spending nothing on.
//
// The model lane cannot invent a figure either, but for a different reason: a
// citation gate on the token stream withholds any answer containing a numeral
// the model typed itself. This lane cannot invent one because it has nothing to
// invent with. Both are enforcement; neither is a promise.
//
// THE DISTINCTION THAT MATTERS MOST is `absent` vs `clean`. "We looked and
// found nothing wrong" and "we have never been able to look" are opposite
// facts, and an owner who hears the first when the second is true will trust a
// surface that was never measured. `run.absentSurfaces` is the only thing that
// separates them, so a payload that does not carry a `run` at all is treated as
// absent everywhere — we do not claim a clean bill of health on the strength of
// an empty list.
//
// Pure — no fetch, no JSX. Seam-tested in tests/chatRouter.test.ts.

/** Owner-facing name for each dashboard surface. One vocabulary, shared with
 *  chatAnswer.js so a refusal and a heading cannot drift apart. */
export const SURFACE_LABEL = {
  home: 'home',
  analytics: ROOMS.analytics.menu.toLowerCase(),
  friction: ROOMS.friction.menu.toLowerCase(),
  health: 'site health',
  paths: ROOMS.paths.menu.toLowerCase(),
  sessions: ROOMS.sessions.menu.toLowerCase(),
  replays: 'replays',
  heatmaps: 'heatmaps',
  errors: 'errors',
  funnels: 'funnels',
  channels: ROOMS.connections.menu.toLowerCase(),
  seo: 'SEO',
  digests: ROOMS.digests.menu.toLowerCase(),
  settings: 'settings',
};

/** Words an owner might actually type, mapped to the surface that answers them.
 *  Deliberately plain — "drop out", not "abandonment rate". Order fixes ties. */
const SURFACE_TERMS = [
  ['errors', ['error', 'errors', 'crash', 'crashes', 'crashed', 'crashing', 'bug', 'bugs', 'exception', 'exceptions', 'javascript', 'broken script']],
  ['funnels', ['funnel', 'funnels', 'checkout', 'drop off', 'dropoff', 'drop out', 'dropping out', 'drops out', 'abandon', 'abandoned', 'abandoning', 'step', 'steps']],
  ['seo', ['seo', 'search', 'google', 'rank', 'ranks', 'ranking', 'rankings', 'keyword', 'keywords', 'serp', 'index', 'indexed', 'indexing', 'organic', 'meta description', 'title tag']],
  ['heatmaps', ['heatmap', 'heatmaps', 'heat map', 'heat maps', 'scroll', 'scrolls', 'scrolling', 'fold']],
  ['replays', ['replay', 'replays', 'recording', 'recordings', 'session recording']],
  ['friction', ['friction', 'dead click', 'dead clicks', 'rage click', 'rage clicks', 'rage', 'click', 'clicks', 'clicking', 'cta', 'button', 'buttons', 'form', 'forms', 'tap', 'taps']],
  ['paths', ['path', 'paths', 'journey', 'journeys', 'navigate', 'navigation', 'where do people go']],
  ['sessions', ['session', 'sessions', 'visitor', 'visitors', 'visit', 'visits']],
  ['channels', ['channel', 'channels', 'referrer', 'referrers', 'campaign', 'campaigns', 'ads', 'advert', 'adverts', 'paid traffic', 'traffic source', 'traffic sources']],
  ['health', ['health', 'speed', 'slow', 'performance', 'vitals', 'core web vitals', 'load time', 'loading']],
  ['analytics', ['analytics', 'traffic', 'conversion', 'conversions', 'converting', 'converts', 'conversion rate']],
  ['digests', ['digest', 'digests']],
];

/** Ways an owner asks "what matters most" without naming a surface. */
const PRIORITY_TERMS = [
  'fix first',
  'first',
  'worst',
  'biggest',
  'most important',
  'most urgent',
  'urgent',
  'priority',
  'priorities',
  'what should i do',
  'where do i start',
  'top issue',
  'top issues',
];

/** How many findings one answer may carry. An answer longer than this stops
 *  being an answer and becomes the list the owner was trying to avoid reading. */
const MAX_FINDINGS = 3;

/** Lowercase, strip punctuation, pad with spaces so single words and phrases
 *  can both be matched with one `includes` and still respect word boundaries. */
function normalise(question) {
  if (typeof question !== 'string') return '';
  const cleaned = question
    .toLowerCase()
    .replace(/[^a-z0-9/_\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? ` ${cleaned} ` : '';
}

const hasTerm = (norm, term) => norm.includes(` ${term} `);

/** A page path typed into the question, e.g. "/pricing". Requires a letter or
 *  digit after the slash so "and/or" is not read as a path. */
function pathIn(norm) {
  const match = norm.match(/\s(\/[a-z0-9][a-z0-9\-_/.]*)/);
  return match ? match[1].replace(/[./]+$/, '') || match[1] : null;
}

/** The surface whose vocabulary the question matched most. Ties go to the
 *  earlier entry in SURFACE_TERMS, which makes the result stable. */
function bestSurface(norm) {
  let winner = null;
  let best = 0;
  for (const [surface, terms] of SURFACE_TERMS) {
    let score = 0;
    for (const term of terms) if (hasTerm(norm, term)) score += 1;
    if (score > best) {
      best = score;
      winner = surface;
    }
  }
  return winner;
}

const openItems = (payload) => (Array.isArray(payload?.items) ? payload.items.filter(Boolean) : []);

/** Rank ascending — the engine already decided what matters most, and this must
 *  not invent a second opinion about it. */
const byRank = (a, b) => (a?.rank ?? Number.MAX_SAFE_INTEGER) - (b?.rank ?? Number.MAX_SAFE_INTEGER);

/** Surfaces the engine had nothing to look at. A payload with no `run` block is
 *  a payload that cannot prove the engine looked at ANYTHING, so nothing may be
 *  reported clean off the back of it. */
function absentSurfaces(payload) {
  if (!payload || typeof payload !== 'object' || !payload.run) return null;
  const list = payload.run.absentSurfaces;
  return Array.isArray(list) ? list : [];
}

function isAbsent(payload, surface) {
  const list = absentSurfaces(payload);
  if (list === null) return true;
  return list.includes(surface);
}

/**
 * Route a question to the rows that answer it.
 *
 * Returns exactly one of:
 *   { kind: 'findings', surface, subject, items }  rows to show
 *   { kind: 'absent',   surface, items: [] }       never measured
 *   { kind: 'clean',    surface, items: [] }       measured, nothing open
 *   { kind: 'unknown',  items: [] }                no vocabulary matched
 *   { kind: 'empty',    items: [] }                nothing typed
 */
export function routeQuestion(question, payload) {
  const norm = normalise(question);
  if (!norm) return { kind: 'empty', items: [] };

  const items = openItems(payload);

  // A named page beats a named surface: someone who types "/pricing" wants that
  // page, whatever else the sentence happens to mention.
  const path = pathIn(norm);
  if (path) {
    const onPath = items.filter((i) => i?.subject === path).sort(byRank);
    if (onPath.length) {
      return {
        kind: 'findings',
        surface: onPath[0].surface ?? null,
        subject: path,
        items: onPath.slice(0, MAX_FINDINGS),
      };
    }
  }

  const surface = bestSurface(norm);
  if (surface) {
    const onSurface = items.filter((i) => i?.surface === surface).sort(byRank);
    if (onSurface.length) {
      return {
        kind: 'findings',
        surface,
        subject: null,
        items: onSurface.slice(0, MAX_FINDINGS),
      };
    }
    return isAbsent(payload, surface)
      ? { kind: 'absent', surface, items: [] }
      : { kind: 'clean', surface, items: [] };
  }

  // No surface named, but the question asks what matters most.
  if (PRIORITY_TERMS.some((term) => hasTerm(norm, term)) && items.length) {
    return {
      kind: 'findings',
      surface: null,
      subject: null,
      items: [...items].sort(byRank).slice(0, MAX_FINDINGS),
    };
  }

  return { kind: 'unknown', items: [] };
}

/** One question per surface that has something to say, in the owner's words.
 *  Each must route back to its own surface — tests/chatRouter.test.ts walks the
 *  round trip, because a suggestion that does not answer teaches the owner the
 *  box is broken. */
const SUGGESTION = {
  errors: 'What is crashing on the site?',
  funnels: 'Where do people drop out of the checkout funnel?',
  seo: 'How is my Google search doing?',
  heatmaps: 'How far down do people scroll?',
  replays: 'Which recordings should I watch?',
  friction: 'What are people clicking that does nothing?',
  paths: 'What journeys do people take through the site?',
  sessions: 'What are my visitors doing?',
  channels: 'Which traffic sources are working?',
  health: 'Is anything slow?',
  analytics: 'How is my traffic doing?',
  digests: 'What was in the last Monday report?',
};

/**
 * The questions THIS workspace can actually answer right now.
 *
 * Derived from the rows that exist, never from a fixed list: a workspace with
 * no SEO findings is never offered an SEO question, because being offered a
 * question that comes back empty is worse than being offered nothing.
 */
export function suggestQuestions(payload) {
  const items = openItems(payload);
  if (!items.length) return [];
  const bestRank = new Map();
  for (const item of items) {
    const surface = item?.surface;
    if (!surface || !SUGGESTION[surface]) continue;
    const rank = item?.rank ?? Number.MAX_SAFE_INTEGER;
    if (!bestRank.has(surface) || rank < bestRank.get(surface)) bestRank.set(surface, rank);
  }
  return [...bestRank.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([surface]) => ({ surface, text: SUGGESTION[surface] }));
}
