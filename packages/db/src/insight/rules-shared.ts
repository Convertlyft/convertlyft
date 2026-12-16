/**
 * What every rule file in the catalogue needs, and nothing else.
 *
 * `rules.ts` was 1,133 lines — 2.3x the 500-line limit — because one file held
 * the helpers, twenty rules and the registry. The seam this split follows is
 * SURFACE FAMILY, which is the seam `rules-seo.ts` already cut by lane: a rule
 * belongs with the other rules an owner reads on the same dashboard page, so
 * the file you open to change what the Paths page says is `rules-paths.ts`.
 *
 * Nothing here decides anything. These are the four shapes and four helpers
 * that would otherwise be copied into six files.
 */

import type { Candidate, Signal, SignalSet } from './types';
import { signalsOf } from './signals';
import { RESULTS, type ResultWords } from '../owner-words';

/** The site's own result words (owner-words RESULTS) by its type; the unknown type's words when it has none. */
export const resultsOf = (set: Pick<SignalSet, 'siteType'>): ResultWords =>
  (set.siteType && (RESULTS as Record<string, ResultWords>)[set.siteType]) || RESULTS.unknown;

/** "a sale", "an enquiry", "an email sign-up" — the article for a result word (RESULTS one). */
export const aOrAn = (word: string): string => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;

/* [removed when published: a note that named a real site or a private business detail] */
export const full = (n: number | null | undefined): string =>
  n == null || !Number.isFinite(Number(n)) ? '—' : Math.round(Number(n)).toLocaleString('en-US');

export const topDevice = (devices: unknown): { device: string; share: number } | null => {
  const entries = Object.entries((devices ?? {}) as Record<string, number>).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((a, [, n]) => a + n, 0);
  const first = entries[0];
  if (total === 0 || !first) return null;
  return { device: first[0], share: first[1] / total };
};

/**
 * Messages that are NOT the site's code, whatever the `in_app` flag says.
 *
 * This list is the direct fix for the engine's worst live output: it was
 * calling Safari's autofill bridge and a benign ResizeObserver notice "site
 * code threw", in red, six times on one page. Spending the worst severity we
 * have on browser noise is how an owner learns to ignore the whole card.
 */
const BENIGN_ERROR = [
  /_AutofillCallbackHandle/i,
  /ResizeObserver loop/i,
  /^Script error\.?$/i,
  /Non-Error promise rejection captured/i,
  /^Load failed$/i,
  /can't find variable: (webkit|__gCrWeb|ceCurrentVideo)/i,
  /Extension context invalidated/i,
];
export const isBenignError = (message: string): boolean =>
  BENIGN_ERROR.some((re) => re.test(message ?? ''));

export const AD_HOST = /doubleclick|googlesyndication|googletagmanager|googleads|adservice|google\.com\/(ccm|rmkt|pagead)|connect\.facebook|analytics\.tiktok/i;

export const trunc = (s: string, n = 48): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** #4: errors and friction count DISTINCT SESSIONS, not clicks. The weekly job
 *  reads them per (kind, path) and per message into `meta.sessions`; a window
 *  read without them (the daily rollups carry no distinct count) gives null,
 *  which can never be more than an early signal. */
export const sessionsOf = (s: Signal): number | null => {
  const v = s.meta?.sessions;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

export type Head = Pick<
  Candidate,
  'ruleId' | 'stableKey' | 'subjectKind' | 'subject' | 'surface' | 'severity' | 'effort'
>;
/** The operator contract — lane, evidence class, claim class, lane state and
 *  the refusal guard — is NOT written per candidate. The engine stamps it from
 *  the rule that fired, so a new rule declares it once and cannot forget it in
 *  the twentieth candidate literal inside its own body. A rule that genuinely
 *  needs to override one (a single rule emitting a measured row and a modelled
 *  one) may still set it here, which is why they are optional rather than
 *  absent. */
export type Stamped = 'lane' | 'evidenceClass' | 'claimClass' | 'laneState' | 'refusalGuard';
export type Body = Omit<Candidate, keyof Head | 'evidence' | Stamped> & {
  evidence?: Candidate['evidence'];
} & Partial<Pick<Candidate, Stamped>>;

/** Shorthand so a rule body reads as the sentence it produces. The contract
 *  fields are placeholders here and are overwritten by `stamp()` in engine.ts;
 *  the values below are only what a rule fired outside the engine would carry. */
export function candidate(head: Head, body: Body): Candidate {
  return {
    evidence: [],
    lane: 'conversion',
    evidenceClass: 'measured',
    laneState: 'ok',
    ...head,
    ...body,
  };
}

// ------------------------------------------------- the site's own baseline ---

/**
 * What this site does, per page, in ONE unit — the thing a page gets compared
 * against instead of a median.
 *
 * THE UNITS LAW, ENFORCED IN ONE PLACE. The live `heatmaps.no-contact`
 * sentence read "N page views on /x produced zero contact clicks, while the
 * rest of the site averages M per 100 sessions" — a per-PAGE-VIEW number for
 * the page beside a per-SESSION number for the site, in the same sentence. Two
 * different denominators cannot be compared, and an owner who checks will find
 * the second number does not mean what it says.
 *
 * So both halves are built here, together, over the pages whose denominator we
 * actually know, and `pages` travels with them so a rule says WHICH pages the
 * comparison covers rather than implying it covered the site.
 *
 * `kind` is not decoration. It decides which sentence a rule is allowed to
 * write, because the two modes count different things over different
 * denominators, and a sentence describing the other one is false.
 */
export interface OutcomeBaseline {
  /** `conversion` — sessions that ARRIVED on a page and went on to convert,
   *  out of the sessions that arrived. `contact` — contact clicks on a page,
   *  out of that page's views. Different numerators, different denominators. */
  kind: 'conversion' | 'contact';
  outcomes: number;
  base: number;
  rate: number;
  /** Pages the comparison covers. Never called "the site". */
  pages: number;
  byPath: Map<string, { outcomes: number; base: number }>;
}

const summarise = (
  kind: OutcomeBaseline['kind'],
  byPath: Map<string, { outcomes: number; base: number }>,
): OutcomeBaseline | null => {
  let outcomes = 0;
  let base = 0;
  for (const v of byPath.values()) {
    outcomes += v.outcomes;
    base += v.base;
  }
  return base > 0 ? { kind, outcomes, base, rate: outcomes / base, pages: byPath.size, byPath } : null;
};

/** Contact clicks per page view. The outcome we can see on every workspace,
 *  including the ones that have mapped nothing — which today is most of them. */
export function contactBaseline(set: SignalSet): OutcomeBaseline | null {
  const byPath = new Map<string, { outcomes: number; base: number }>();
  // `page.exit` and `contact.click` both carry that page's view count as their
  // denominator, so the union of the two is every page we can measure at all.
  // A page with views and no clicks belongs in the denominator; that IS the
  // finding for `heatmaps.no-contact`.
  for (const s of signalsOf(set, 'page.exit')) {
    if (s.subject && s.denominator != null && s.denominator > 0) byPath.set(s.subject, { outcomes: 0, base: s.denominator });
  }
  for (const s of signalsOf(set, 'contact.click')) {
    if (!s.subject) continue;
    const base = s.denominator != null && s.denominator > 0 ? s.denominator : byPath.get(s.subject)?.base;
    if (base == null || base <= 0) continue;
    byPath.set(s.subject, { outcomes: (byPath.get(s.subject)?.outcomes ?? 0) + s.n, base });
  }
  return summarise('contact', byPath);
}

/** Conversions per session that ARRIVED on the page. The real §4E measure, and
 *  it exists only where the owner has mapped a conversion and it has fired. */
export function conversionBaseline(set: SignalSet): OutcomeBaseline | null {
  const byPath = new Map<string, { outcomes: number; base: number }>();
  for (const s of signalsOf(set, 'page.conversion')) {
    if (s.subject && s.denominator != null && s.denominator > 0) {
      byPath.set(s.subject, { outcomes: s.n, base: s.denominator });
    }
  }
  return summarise('conversion', byPath);
}

/**
 * The best outcome this workspace actually has.
 *
 * Conversions win when there are any. A workspace with a conversion mapped that
 * [removed when published: a note that named a real site or a private business detail]
 * top-scoring open insight for exactly that reason — has a landing-page rate of
 * zero on every page, and naming a page for that would be the mapping gap
 * wearing a page's name. It falls back to contact clicks, which is a smaller
 * claim honestly worded, rather than to silence.
 */
export function outcomeBaseline(set: SignalSet): OutcomeBaseline | null {
  const conv = conversionBaseline(set);
  if (conv && conv.rate > 0) return conv;
  const contact = contactBaseline(set);
  return contact && contact.rate > 0 ? contact : null;
}

/**
 * R-S11-02: the whole site's rate of a friction signal per page view, like for like with one page's: the same
 * count over the same unit, on every page we can measure (`page.exit` and the signals' own page views, as
 * `contactBaseline` does). Null when no page's views are known.
 */
export function pageViewRate(set: SignalSet, keys: readonly string[]): { value: number; n: number } | null {
  const views = new Map<string, number>();
  for (const s of [...signalsOf(set, 'page.exit'), ...keys.flatMap((k) => signalsOf(set, k))]) {
    if (s.subject && s.denominator != null && s.denominator > 0) views.set(s.subject, s.denominator);
  }
  let n = 0;
  let count = 0;
  for (const v of views.values()) n += v;
  for (const k of keys) for (const s of signalsOf(set, k)) if (views.has(s.subject)) count += s.n;
  return n > 0 ? { value: count / n, n } : null;
}

/** One decimal, for "N per 100". A whole percent rounds 9.1 and 8.6 to the
 *  same number and the comparison stops being one. */
export const per100 = (rate: number): string => (rate * 100).toFixed(1);
