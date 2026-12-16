// Pure math behind the Funnels page: the most-lost move, step transitions, the
// share of step 1 (steps and headline), the compare chip, duration humanizing. No fetches, no JSX —
// seam-tested in tests/funnelInsights.test.ts.

// True when the counts array is missing, empty, or all zeros.
export const allZero = (counts) => !counts || counts.length === 0 || counts.every((n) => !n);

// Step i → i+1 transition: people lost and whole-percent conversion of the
// previous step. pct is null when no one reached step i — never invent a rate.
export function transition(counts, i) {
  const prev = counts?.[i] ?? 0;
  const next = counts?.[i + 1] ?? 0;
  return {
    lost: Math.max(prev - next, 0),
    pct: prev > 0 ? Math.round((next / prev) * 100) : null,
  };
}

// MOST LOST: the step-to-step move that lost the biggest SHARE of its people
// (Funnels redesign, app audit 2026-09-30, brief change 4). Ties go to the move
// that lost more people. It replaces the move that lost the most people by
// HEADCOUNT, which always landed on step 1 → 2 when step 1 is "any page" and
// called everyone who never opened that section someone who "left", while 95
// in 100 product viewers not adding to cart went unnamed. It also replaces the
// amber-under-50 rule: amber now marks this one move, with its words.
// The share rule is the brief's pick; the owner can overrule it (open
// question 4). null unless someone started and someone left somewhere.
// CVL-388 S16: a move that started with fewer than MOST_LOST_MIN_PEOPLE people is never "most lost" (the
// [removed when published: a note that named a real site or a private business detail]
// product viewers not adding to cart. packages/db/src/funnel-main.ts funnelVerdict holds the same rule.
export const MOST_LOST_MIN_PEOPLE = 30;

export function mostLost(counts) {
  if (!counts || counts.length < 2 || !((counts[0] ?? 0) > 0)) return null;
  let best = null;
  for (let i = 0; i < counts.length - 1; i += 1) {
    const { lost } = transition(counts, i);
    const from = counts[i] ?? 0;
    if (!(from >= MOST_LOST_MIN_PEOPLE) || lost <= 0) continue;
    const share = lost / from;
    if (!best || share > best.share || (share === best.share && lost > best.lost)) best = { index: i, lost, share };
  }
  return best ? { index: best.index, lost: best.lost } : null;
}

// THE ONE ROUNDING. The share of step-1 people who reached a step, in whole
// percent — the big number on each bar AND the headline. The headline used to
// round to tenths on its own, so 19 of 253 (7.5%) read "1 in 10 people
// finished" above a last bar reading 8% (app audit 2026-09-30, funnels).
// null when nobody is at step 1: there is nothing to divide by.
export function shareOfFirst(n, first) {
  if (!(first > 0)) return null;
  return Math.round(((n ?? 0) / first) * 100);
}

// The bar's label. Never "0%" while someone reached the step.
export function shareLabel(n, first) {
  const pct = shareOfFirst(n, first);
  if (pct == null) return '0%';
  return pct === 0 && n > 0 ? '<1%' : `${pct}%`;
}

// "8 in 100" — the same number, the way the headline says it (the Funnels left list says it the same way).
export function inHundred(n, first) {
  const pct = shareOfFirst(n, first);
  return pct === 0 && n > 0 ? 'fewer than 1 in 100' : `${pct} in 100`;
}

// Overall finish headline from last/first. null when step 1 is empty.
export function headline(counts) {
  if (!counts || counts.length < 2) return null;
  const first = counts[0] ?? 0;
  const last = counts[counts.length - 1] ?? 0;
  if (first <= 0) return null;
  if (last === 0) return 'No one finished';
  const said = inHundred(last, first);
  return `${said[0].toUpperCase()}${said.slice(1)} visits finished`;
}

// The chip beside the headline: the prior range's finish share, in the
// headline's own words. It compared finisher COUNTS (19 against 17 read "+12%
// vs prior") beside a RATE. null without a comparable prior range.
export function finishDelta(counts, prior) {
  if (!counts || !prior || counts.length < 2 || prior.length !== counts.length) return null;
  const first = counts[0] ?? 0;
  const before = prior[0] ?? 0;
  if (!(first > 0) || !(before > 0)) return null;
  const last = counts[counts.length - 1] ?? 0;
  const was = prior[prior.length - 1] ?? 0;
  const [now, then] = [shareOfFirst(last, first), shareOfFirst(was, before)];
  // Equal whole percents read as no change; under 1 in 100 the raw shares decide.
  const [a, b] = now === then && now === 0 ? [last / first, was / before] : [now, then];
  return { trend: a > b ? 'up' : a < b ? 'down' : 'neutral', label: `was ${inHundred(was, before)}` };
}

// [removed when published: a note that named a real site or a private business detail]
export function humanizeSeconds(s) {
  if (s == null || !Number.isFinite(s) || s < 0) return null;
  const r = Math.round(s);
  if (r < 1) return 'under 1s';
  if (r < 60) return `${r}s`;
  if (r < 3600) {
    const m = Math.floor(r / 60);
    const sec = r % 60;
    return sec > 0 ? `${m}m ${sec}s` : `${m}m`;
  }
  const h = Math.floor(r / 3600);
  const m = Math.floor((r % 3600) / 60);
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}
