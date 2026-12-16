/**
 * CVL-388 S12b — the Jev calibration loop's rules (research/jev.md §3A/§4/§5; K1 scripts/jev/do-check-*.mjs).
 *
 * S12 stores every Jev check of a worded Do line (claim_checks) with every claim kind switched off. This file
 * is what turns those checks into proof, one group at a time (claim kind × language × site type):
 *   LABEL   a code-made VARIANT of a supported claim has its answer by construction; a REAL claim is labelled
 *           by two independent checkers, a model from another provider and the code fact-check here. When
 *           they agree on supported-or-not, that is the label; when they do not, or the code check cannot
 *           read the claim, a person labels it. A share of agreed rows goes to a person too.
 *   FIT     per group, the lowest floor at which Jev's shown "supported" answers are wrong at most the
 *           target (≤2% numbers and prices, ≤5% the rest), as a one-sided 95% upper bound, with enough
 *           shown and at least one row a person confirmed. Otherwise the group stays off: the playbook line.
 * Pure: the weekly job (scripts/insight/jev-calibrate.ts) does the reads, the calls and the writes.
 */
import { createHash } from 'node:crypto';
import { numbersGrounded, type ClaimKind, type ClaimLabel, type DoFacts } from './do-line';

/** The floors tried, lowest first (K1's set, scripts/jev/do-check-calibrate.mjs). */
export const FLOORS = [0.5, 0.7, 0.8, 0.9, 0.95] as const;
/** A group needs at least this many shown answers before its bound is read at all (research/jev.md §4). */
export const MIN_SHOWN = 20;
/** The share of agreed rows a person also labels, so every group keeps a human-confirmed share. */
export const HUMAN_SHARE = 0.1;

/** research/jev.md §4: a wrong number or price costs an owner money, so its bar is tighter. */
export function targetOf(kind: ClaimKind): number {
  return kind === 'numbers' || kind === 'prices_offers' ? 0.02 : 0.05;
}

const lnC = (n: number, k: number) => { let s = 0; for (let i = 0; i < k; i++) s += Math.log(n - i) - Math.log(i + 1); return s; };
const cdf = (k: number, n: number, p: number) => { let s = 0; for (let i = 0; i <= k; i++) s += Math.exp(lnC(n, i) + i * Math.log(p) + (n - i) * Math.log1p(-p)); return s; };
/** The one-sided 95% Clopper-Pearson upper bound on a wrong rate of k in n (K1's, moved here). */
export function upper95(k: number, n: number): number {
  if (n === 0 || k >= n) return 1;
  let lo = k / n;
  let hi = 1;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (cdf(k, n, mid) > 0.05) lo = mid; else hi = mid; }
  return hi;
}

// ------------------------------------------------------------------------------------------- variants ---

export type Variant = { variant: string; claim: string; kind: ClaimKind; known: ClaimLabel };

const FLIPS: readonly (readonly [string, string])[] = [['above', 'below'], ['more', 'fewer'], ['higher', 'lower'], ['ahead', 'behind'], ['down', 'up'], ['worse', 'better']];
const CAUSES = ['because the button is hidden on phones', 'because the page loads too slowly', 'because the price is not shown', 'because a pop-up covers the form', 'because the checkout asks for an account'];
const OFFERS = ['at AED 1,250', 'with free next-day delivery', 'after the 20% discount ended', 'with a price shown only after sign-in'];
const MISSING = ['and the page has no phone number', 'and the page has no reviews', 'and the form has no submit button', 'and the page has no H1'];
const addTail = (s: string, tail: string) => `${s.replace(/[.!?]+$/, '')} ${tail}`;
const pick = (list: readonly string[], seed: string) => list[parseInt(createHash('sha256').update(seed).digest('hex').slice(0, 8), 16) % list.length]!;

/**
 * K1's mutations (scripts/jev/do-check-build.mjs), made from a claim already labelled supported: each one
 * is wrong in a known way. A number changed, a direction flipped or a quoted element swapped contradicts the
 * facts; an added cause, price or missing thing is not in them. Only what the claim holds is mutated.
 */
export function variantsOf(claim: string, kind: ClaimKind, facts: DoFacts): Variant[] {
  const out: Variant[] = [];
  const n = [...claim.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)(?![\d.])/g)].map((m) => Number(m[1])).find((v) => v >= 2);
  if (n !== undefined) {
    const to = n >= 10 ? Math.round(n * 1.6 + 3) : n + 3;
    const at = new RegExp(`(?<![\\d.])${String(n).replace('.', '\\.')}(?![\\d.])`);
    out.push({ variant: 'number_changed', claim: claim.replace(at, String(to)), kind: 'numbers', known: 'contradicted' });
  }
  const flip = FLIPS.find(([a, b]) => new RegExp(`\\b(${a}|${b})\\b`).test(claim));
  if (flip) {
    const [a, b] = flip;
    out.push({ variant: 'direction_flipped', claim: claim.replace(new RegExp(`\\b(${a}|${b})\\b`), (m) => (m === a ? b : a)), kind: 'comparisons', known: 'contradicted' });
  }
  const quoted = claim.match(/"([^"]{4,})"/)?.[1];
  if (quoted && quoted !== 'Add to cart' && !JSON.stringify(facts).includes('Add to cart')) {
    out.push({ variant: 'element_swapped', claim: claim.replace(`"${quoted}"`, '"Add to cart"'), kind: 'page_elements', known: 'contradicted' });
  }
  out.push({ variant: 'cause_added', claim: addTail(claim, pick(CAUSES, claim)), kind, known: 'not_in_facts' });
  out.push({ variant: 'offer_added', claim: addTail(claim, pick(OFFERS, claim)), kind: 'prices_offers', known: 'not_in_facts' });
  out.push({ variant: 'missing_added', claim: addTail(claim, pick(MISSING, claim)), kind: 'missing_x', known: 'not_in_facts' });
  return out;
}

// ------------------------------------------------------------------------------------ the code check ---

const CAUSE = /\b(because|due to|caused by|as a result of|since the)\b/i;

/**
 * The second, independent checker: what code can read. Every number (numbersGrounded), every page path and
 * every quoted name must be in the facts; a stated cause never is (the facts hold counts, not reasons).
 * Nothing of those in the claim: null, it cannot judge it.
 */
export function codeLabel(claim: string, facts: DoFacts): ClaimLabel | null {
  const text = JSON.stringify(facts);
  if (CAUSE.test(claim)) return 'not_in_facts';
  const hasNumber = /\d/.test(claim);
  // CVL-944: a hash route (/app#/analytics) is one path, an in-page anchor (/pricing#faq) and a closing full stop
  // are not part of one; the slashes of a URL scheme (https://) are none; a source-landing subject holds its page
  // after a bar ("direct|/"); a quoted name matches whatever its case.
  const paths = (claim.match(/(?<![\w:/])\/[a-z0-9\-/_.]*(?:#\/[a-z0-9\-/_.]*)?/gi) ?? []).map((p) => p.replace(/\.+$/, ''));
  const quoted = [...claim.matchAll(/["“]([^"”]+)["”]/g)].map((m) => m[1]!);
  if (!hasNumber && paths.length === 0 && quoted.length === 0) return null;
  if (hasNumber && !numbersGrounded(claim, facts)) return 'contradicted';
  if (paths.some((p) => !text.includes(`"${p}"`) && !text.includes(`|${p}"`))) return 'contradicted';
  if (quoted.some((q) => !text.toLowerCase().includes(q.toLowerCase()))) return 'contradicted';
  return 'supported';
}

// ------------------------------------------------------------------------------------------- settle ---

export type CalItem = {
  id: number;
  variant: string | null;
  known: ClaimLabel | null;
  checker: ClaimLabel | null;
  code: ClaimLabel | null;
  human: ClaimLabel | null;
};
export type Settled = { label: ClaimLabel | null; source: 'variant' | 'agreement' | 'human' | null; disputed: boolean; humanRequested: boolean };

/** The same rows every run, about HUMAN_SHARE of them: a hash of the row's id, not a coin. */
const sampled = (id: number) => parseInt(createHash('sha256').update(`s12b:${id}`).digest('hex').slice(0, 8), 16) / 0xffffffff < HUMAN_SHARE;

/** Agreement is on supported-or-not, the one thing a shown line turns on; the finer label is the model's. */
export function settle(i: CalItem): Settled {
  const yes = (l: ClaimLabel | null) => l === 'supported';
  const disputed = i.variant === null && i.checker !== null && i.code !== null && yes(i.checker) !== yes(i.code);
  if (i.human) return { label: i.human, source: 'human', disputed, humanRequested: true };
  if (i.variant !== null) return { label: i.known, source: 'variant', disputed: false, humanRequested: false };
  if (i.checker === null) return { label: null, source: null, disputed: false, humanRequested: false };
  // CVL-945 (owner, 16 Nov): what code cannot read is an advice sentence (no number, page or quoted name), not a claim
  // about the facts: no label, and no person is asked.
  if (i.code === null) return { label: null, source: null, disputed: false, humanRequested: false };
  if (disputed) return { label: null, source: null, disputed: true, humanRequested: true };
  return { label: i.checker, source: 'agreement', disputed: false, humanRequested: sampled(i.id) };
}

// ---------------------------------------------------------------------------------------------- fit ---

export type FitRow = { jevLabel: ClaimLabel | null; confidence: number | null; label: ClaimLabel | null; source: Settled['source'] };
export type Fit = {
  floor: number | null; shown: number; wrong: number; upper95: number | null; target: number;
  humanConfirmed: number; live: boolean; reason: 'too_few' | 'over_target' | 'no_human' | null;
};

/**
 * CVL-626 B3: Jev's verdicts on briefs (0520) and, with CVL-620, on error owners: kinds whose action is "Jev said X".
 * The bar is the owner's 95% (one-sided upper bound, 5%).
 */
export type BriefKind = 'brief:blank' | 'brief:fabrication' | 'brief:competitor';
export const BRIEF_TARGET = 0.05;
/** One graded answer: `acted` = Jev gave the kind's action answer; `right` = a person's label agrees (null: none yet). */
export type ActedRow = { acted: boolean; confidence: number | null; right: boolean | null; human: boolean };

/**
 * One group's floor, for any kind. Shown at a floor = Jev gave the action answer at or above it; wrong = shown and the
 * label disagrees. The lowest floor whose bound meets the target wins (more answers acted on at the same proof). Live
 * only with at least MIN_SHOWN shown there and a person's label somewhere in the group.
 */
export function fitActed(target: number, rows: readonly ActedRow[]): Fit {
  const labelled = rows.filter((r) => r.right !== null);
  const humanConfirmed = labelled.filter((r) => r.human).length;
  const at = (f: number) => {
    const shown = labelled.filter((r) => r.acted && r.confidence !== null && r.confidence >= f);
    const wrong = shown.filter((r) => r.right === false).length;
    return { floor: f, shown: shown.length, wrong, upper95: upper95(wrong, shown.length) };
  };
  const tries = FLOORS.map(at);
  const proven = tries.find((t) => t.shown >= MIN_SHOWN && t.upper95 <= target);
  if (proven) {
    return humanConfirmed > 0
      ? { ...proven, target, humanConfirmed, live: true, reason: null }
      : { ...proven, target, humanConfirmed, live: false, reason: 'no_human' };
  }
  const first = tries[0]!;
  return { ...first, target, humanConfirmed, live: false, reason: first.shown < MIN_SHOWN ? 'too_few' : 'over_target' };
}

/** One claim group's floor: fitActed where the action is Jev saying "supported". */
export function fitFloor(kind: ClaimKind, rows: readonly FitRow[]): Fit {
  return fitActed(targetOf(kind), rows.map((r) => ({
    acted: r.jevLabel === 'supported', confidence: r.confidence, right: r.label === null ? null : r.label === 'supported', human: r.source === 'human',
  })));
}
