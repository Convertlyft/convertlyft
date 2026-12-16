/**
 * CVL-388 S12 — the Do line's WORD + CHECK (owner ruling Q5; research/jev.md §3A/B).
 *
 * PICK (S11) stores the playbook line on the insight (do_text). WORD asks a model to say it for this
 * page; CHECK proves the worded sentence against the facts before it may be shown: first in code (every
 * number must be in the facts or follow from one ratio of them, else no Jev call), then one Jev question
 * per claim. Every answer is stored (claim_checks, 0395). A kind of claim is shown only when S12b has
 * proven its floor; until then every switch is off and the owner reads the playbook line, unchanged.
 */

/** The facts a Do line or a banner is checked against: plain JSON, numbers computed by us. */
export type DoFacts = Record<string, unknown>;

const NUM = /\d+(?:[.,]\d+)?/g;
const numsOf = (s: string): number[] => [...s.matchAll(NUM)].map((m) => Number(m[0].replace(/,(?=\d{3}\b)/g, '').replace(',', '.')));

/**
 * Every number in the sentence is in the facts. A percentage ("1.4%") may instead follow from one ratio
 * of two fact numbers, or be a fact rate shown as a percent (rounded to a whole or one decimal). Only a
 * number written with % gets that leeway: a plain "3" must be a 3 in the facts (K1's grounding rule,
 * scripts/jev/do-check-build.mjs, tightened so a small count cannot pass as some ratio).
 */
export function numbersGrounded(sentence: string, facts: DoFacts): boolean {
  const said = [...String(sentence).matchAll(/(\d+(?:[.,]\d+)?)\s*(%)?/g)]
    .map((m) => ({ n: Number(m[1]!.replace(/,(?=\d{3}\b)/g, '').replace(',', '.')), pct: Boolean(m[2]) }));
  if (said.length === 0) return true;
  const have = new Set(numsOf(JSON.stringify(facts)));
  const base = [...have].filter((n) => n > 0 && n < 1e7);
  const pct = new Set<number>();
  for (const a of base) for (const b of base) {
    if (a > b) continue;
    const p = (a / b) * 100;
    pct.add(Math.round(p)); pct.add(Math.round(p * 10) / 10);
  }
  for (const r of base) if (r < 1) { pct.add(Math.round(r * 100)); pct.add(Math.round(r * 1000) / 10); }
  return said.every(({ n, pct: isPct }) => have.has(n) || (isPct && pct.has(n)));
}

/** One claim per sentence and per clause joined by ", and" / ";" — one condition per Jev question. */
export function claimsOf(text: string): string[] {
  return String(text ?? '')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“])/)
    .flatMap((s) => s.split(/,\s+and\s+|;\s+/))
    .map((c) => c.trim().replace(/[.!?;,]+$/, '').trim())
    .filter(Boolean);
}

/** The kinds of claim K1 calibrates separately (scripts/jev/do-check-set.json). */
export const CLAIM_KINDS = ['numbers', 'comparisons', 'page_elements', 'prices_offers', 'missing_x'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

/** K1's claim kind for a claim (scripts/jev/do-check-build.mjs kindOf), so S12b's floors apply per kind. */
export function kindOf(claim: string): ClaimKind {
  const s = String(claim);
  if (/AED|\$|price|shipping|offer|discount/i.test(s)) return 'prices_offers';
  if (/\bno\b|\bnone\b|nothing|\bnot\b|missing|without|never/i.test(s)) return 'missing_x';
  if (/against|than|above|below|median|average|previous|before|week before|\bdown\b|fewer|more|ahead/i.test(s)) return 'comparisons';
  if (/"[^"]+"|“[^”]+”|element|button/i.test(s)) return 'page_elements';
  return 'numbers';
}

export type ClaimLabel = 'supported' | 'contradicted' | 'not_in_facts' | 'unclear';
/** One Jev question: "Do the numbers and names in `facts` support `claim`?" (K1, do-check-jev.mjs). */
export type DoAsk = (claim: string, facts: DoFacts) => Promise<{ label: ClaimLabel; confidence: number }>;
export type ClaimCheck = { claim: string; kind: ClaimKind; label: ClaimLabel; confidence: number };
export type DoLineReason = 'word_failed' | 'number_not_in_facts' | 'check_failed' | Exclude<ClaimLabel, 'supported'> | 'below_floor' | 'kind_not_live';
export type DoLineResult = {
  /** What the owner reads. */
  text: string;
  source: 'jev_checked' | 'playbook';
  /** Why the playbook line is shown; null when the worded line is. */
  reason: DoLineReason | null;
  /** The worded sentence, shown or not (S12b reads it). */
  worded: string | null;
  checks: ClaimCheck[];
};

/**
 * WORD, then CHECK. The worded line is shown only when its numbers are all in the facts, every claim is
 * `supported` at or above `floor`, and every claim's kind is switched on (`switches`, proven by S12b).
 * Anything else, including a failure of either call, shows the playbook line. Every check is returned
 * for claim_checks, shown or not, so the shadow data S12b calibrates on is complete.
 */
export async function checkDoLine(o: {
  playbook: string;
  facts: DoFacts;
  word: (playbook: string, facts: DoFacts) => Promise<string>;
  ask: DoAsk;
  switches: Partial<Record<ClaimKind, boolean>>;
  floor: number;
  /** S12b: each live kind's proven floor (jev_floors); a kind without one is held to `floor`. */
  floors?: Partial<Record<ClaimKind, number>>;
}): Promise<DoLineResult> {
  const keep = (reason: DoLineReason, worded: string | null, checks: ClaimCheck[] = []): DoLineResult =>
    ({ text: o.playbook, source: 'playbook', reason, worded, checks });
  let worded: string;
  try {
    worded = String(await o.word(o.playbook, o.facts)).trim();
  } catch {
    return keep('word_failed', null);
  }
  if (!worded) return keep('word_failed', null);
  if (!numbersGrounded(worded, o.facts)) return keep('number_not_in_facts', worded);
  const checks: ClaimCheck[] = [];
  try {
    for (const claim of claimsOf(worded)) {
      const a = await o.ask(claim, o.facts);
      checks.push({ claim, kind: kindOf(claim), label: a.label, confidence: a.confidence });
    }
  } catch {
    return keep('check_failed', worded, checks);
  }
  const notSupported = checks.find((c) => c.label !== 'supported');
  if (notSupported) return keep(notSupported.label as DoLineReason, worded, checks);
  if (checks.some((c) => c.confidence < (o.floors?.[c.kind] ?? o.floor))) return keep('below_floor', worded, checks);
  if (checks.some((c) => !o.switches[c.kind])) return keep('kind_not_live', worded, checks);
  return { text: worded, source: 'jev_checked', reason: null, worded, checks };
}

/** WHICH KINDS ARE SHOWN is S12b's: jev_floors (0477) names each proven kind and its floor (jev-floors.ts
 *  liveFloors); a kind it does not name is not shown. This is the floor a kind without one is held to. */
export const DO_LINE_FLOOR = 0.9;
/** The wording prompt's version, stored on every check so S12b re-calibrates when it changes. */
export const DO_WORD_PROMPT_VERSION = 'do-word-1';
/** The facts' shape (do-line-step factsOf), stored on every check: a change re-calibrates every group (S12b). */
export const DO_FACTS_VERSION = 'do-facts-1';

/**
 * B. A room's one-sentence banner (research/jev.md §3B; Orchestrator 2026-10-19): the same WORD + CHECK,
 * with the room's template sentence (built from its numbers, always true) as the fallback. Never called
 * while a page renders: a room's build step (Home, Traffic, SEO Overview…) checks its banner and stores the
 * result (surface 'banner'); with every kind off the template sentence shows, byte for byte.
 */
export function checkBanner(o: Omit<Parameters<typeof checkDoLine>[0], 'playbook'> & { template: string }): Promise<DoLineResult> {
  const { template, ...rest } = o;
  return checkDoLine({ ...rest, playbook: template });
}
