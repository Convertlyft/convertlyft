/**
 * CVL-446 W1 / O4, owner decision A (2026-10-22): `cvl_check_claim` with `against: "site"` checks page copy against the
 * site's own crawled pages, not only figures against analytics receipts. The writer lane's 4 drafts had 76 of 383
 * [removed when published: a note that named a real site or a private business detail]
 * page) and every feature claim passed unread.
 *
 * TWO CHECKS, BOTH MUST HOLD (review of #1448: a false certification is the failure that matters):
 *   1. the draft writer's own gate (apps/web/seo-draft-gate.mjs gateSentence): every figure, price, time, guarantee,
 *      superlative, credential and name the sentence states is somewhere on the site;
 *   2. a sentence with a figure is a near-quote of one site sentence (quotedOnSite): its figures with their
 *      neighbours, all its content words in the same order, negated as the site's is.
 * Receipts, when submitted, are read FIRST: a sentence they contradict is refused whatever the site says.
 *
 * LIMIT: a sentence with no figure, price, time, guarantee, superlative, credential or name is not checked: it is
 * `ok` with `checked: false`, and `limit` says so. Pure: no I/O.
 */
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { GATE_REASON, gateSentence, sourceOf } from '../../../../apps/web/seo-draft-gate.mjs';
import { checkClaim, splitSentences, type ClaimReceipt, type ClaimVerdict } from './check-claim';
import { RULES } from './claim-rules';

export const COPY_LIMIT =
  'Checked against the site’s own crawled pages: each figure with the words beside it, and the prices, times, guarantees, superlatives, credentials and names a sentence states. A sentence with none of these (“runs A/B tests”) is not checked: it is ok with checked false.';

/**
 * "six steps" and "6 steps" are the same fact (W3). Number words two to twelve read as digits on BOTH sides. Never
 * "one": it is a pronoun as often as a figure ("One trip to your site"), and as a figure it would make "1" said.
 */
const NUMBER_WORDS: Record<string, string> = {
  two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12',
};
const NUMBER_WORD_RE = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')})\\b`, 'gi');
const digits = (text: string): string => text.replace(NUMBER_WORD_RE, (w) => NUMBER_WORDS[w.toLowerCase()]!);

/** Words as a check compares them: lower-cased, a figure kept whole ("5,000", "$15", "90%"), edge punctuation off. */
const TOKEN = /[$£€]?[\p{L}\p{N}]+(?:[.,'’][\p{L}\p{N}]+)*%?/gu;
const words = (text: string): string[] => [...text.toLowerCase().matchAll(TOKEN)].map((m) => m[0]);
const FIGURE = /\d/;

/**
 * Reviews 2–3 of #1448: binding a figure to its neighbours, its nearest subject or its clause each let a false sentence
 * [removed when published: a note that named a real site or a private business detail]
 * "never kept, 90 days"). So a sentence with a figure must be a NEAR-QUOTE of one site sentence: that sentence holds
 * every figure with the word before and after it, holds all of this sentence's content words as ONE RUN, in the same
 * order (stemmed; function words and common verbs aside), and is negated exactly when this one is. A paraphrase the site
 * never wrote is refused: a false refusal is the safe way to be wrong.
 */
// Review 4 of #1448: qualifiers ("at least", "only", "up to", "more than", "every") change what a figure means, so they
// are content and must match the site's; only words that never change a figure's meaning are left out.
const FUNCTION_WORDS = new Set(('a an the and or but if then so to of in on for from by with per as into '
  + 'is are was were be been being am has have had do does did get gets got can could will would may might must shall should '
  + 'keep keeps kept make makes made run runs show shows include includes come comes start starts give gives take takes '
  + 'it its this that these those there here we our you your they their he she his her i me my us them who which what one').split(' '));
const NEGATION = /^(?:not|no|never|without|none|nothing|cannot|can't|won't|don't|doesn't|isn't|aren't|wasn't|weren't|n't)$/;
const stem = (w: string): string => w.replace(/ies$/, 'y').replace(/(?:ing|ed|es|s)$/, '');
/** The site's words, by page: one text, or the pages it was read from (closest_site_sentence names the page). */
export type SiteText = string | ReadonlyArray<{ page: string; text: string }>;
interface SiteSentence { page: string | null; raw: string; words: string[] }
/** A text's sentences, each as its words, with the page and the sentence as written. */
const sentencesOf = (text: string, page: string | null = null): SiteSentence[] =>
  // Matched with number words read as digits; `raw` keeps the page's own words, as closest_site_sentence returns them.
  text.split(/(?<=[.!?])\s+|\n+/).map((raw) => ({ page, raw: raw.trim(), words: words(digits(raw)) })).filter((c) => c.words.length > 0);
const negated = (ws: readonly string[]): boolean => ws.some((w) => NEGATION.test(w));
const contentOf = (ws: readonly string[]): string[] => ws.filter((w) => !FUNCTION_WORDS.has(w) && !NEGATION.test(w)).map((w) => (FIGURE.test(w) ? w : stem(w)));

/**
 * `want` appears in `have` as one run, side by side (function words aside): "Free from $15 a month" is not the site's
 * [removed when published: a note that named a real site or a private business detail]
 * month pro.
 */
function inRun(want: readonly string[], have: readonly string[]): boolean {
  if (want.length === 0) return true;
  for (let i = 0; i + want.length <= have.length; i += 1) if (want.every((w, k) => have[i + k] === w)) return true;
  return false;
}

/** The site sentence this one near-quotes, or null. */
function quotedOnSite(sentence: string, siteSentences: readonly SiteSentence[]): boolean {
  const ws = words(sentence);
  const windows = ws.flatMap((t, i) => (FIGURE.test(t) ? [ws.slice(Math.max(0, i - 1), i + 2).join(' ')] : []));
  const content = contentOf(ws);
  const neg = negated(ws);
  return siteSentences.some(({ words: site }) => {
    if (negated(site) !== neg) return false;
    const flat = ` ${site.join(' ')} `;
    if (!windows.every((w) => flat.includes(` ${w} `))) return false;
    return inRun(content, contentOf(site));
  });
}

/**
 * Orchestrator 2026-10-22: a refusal names the site's own sentence that holds the same figure (most figures in common,
 * then most content words), with its page, so the writer can reuse the page's exact words — and a real contradiction
 * ("every 5 seconds" against the page's "every 10 seconds") shows at once. Null when no site sentence shares a figure.
 */
export const CLOSEST_MAX_CHARS = 300;
/** The label site-source.ts gives the owner's site context among the parts. */
export const SITE_CONTEXT = 'site context';
function closestOnSite(sentence: string, siteSentences: readonly SiteSentence[]): { text: string; page: string | null } | null {
  const ws = words(sentence);
  const figures = new Set(ws.filter((w) => FIGURE.test(w)));
  if (figures.size === 0) return null;
  const content = new Set(contentOf(ws));
  let best: { s: SiteSentence; figs: number; words: number } | null = null;
  for (const s of siteSentences) {
    // [removed when published: a note that named a real site or a private business detail]
    if (s.page === SITE_CONTEXT) continue;
    const figs = s.words.filter((w) => figures.has(w)).length;
    if (figs === 0) continue;
    const shared = contentOf(s.words).filter((w) => content.has(w)).length;
    if (!best || figs > best.figs || (figs === best.figs && shared > best.words)) best = { s, figs, words: shared };
  }
  return best ? { text: best.s.raw.slice(0, CLOSEST_MAX_CHARS), page: best.s.page } : null;
}

/** What the gate reads beside the plain words: a figure, a currency, or a capitalised word past the first. */
const isChecked = (sentence: string): boolean => FIGURE.test(sentence) || /[$£€]/.test(sentence) || /\s\p{Lu}/u.test(sentence);

/** Receipt rules that mean the receipts CONTRADICT the sentence (not that it names nothing they hold). */
const CONTRADICTS = new Set(['direction_contradicts', 'figure_not_published', 'absent_not_zero', 'modelled_unlabelled', 'window_mismatch']);
const contradicted = (v: ClaimVerdict): boolean => !v.ok && (v.corrected_sentence !== null || CONTRADICTS.has(v.rule_code));

type Closest = { text: string; page: string | null } | null;
type SentenceVerdict = { sentence: string; evidence_from?: 'site' | 'receipts'; checked?: boolean; reason?: string; closest_site_sentence?: Closest } & ClaimVerdict;
export type CopyVerdict = (ClaimVerdict & { reason?: string }) & { unchecked: number; sentences: SentenceVerdict[] };

function refuse(sentence: string, reason: string, span: string, siteSentences: readonly SiteSentence[]): SentenceVerdict {
  return {
    sentence, ok: false, rule: RULES.not_on_site.rule, rule_code: 'not_on_site', rule_text: RULES.not_on_site.text,
    offending_span: span, corrected_sentence: null, reason, checked: true,
    closest_site_sentence: closestOnSite(digits(sentence), siteSentences),
  };
}

function onePiece(sentence: string, src: unknown, siteSentences: readonly SiteSentence[], receipts: readonly ClaimReceipt[]): SentenceVerdict {
  if (receipts.length) {
    const v = checkClaim(sentence, receipts);
    if (v.ok) return { sentence, ...v, evidence_from: 'receipts', checked: true };
    if (contradicted(v)) return { sentence, ...v, checked: true };
  }
  const folded = digits(sentence);
  const gate = gateSentence(folded, src) as { ok: boolean; kind?: string; tokens?: string[] | null };
  if (!gate.ok) {
    const reason = (GATE_REASON as Record<string, string>)[gate.kind ?? 'claim'] ?? GATE_REASON.claim;
    return refuse(sentence, reason, gate.tokens?.length ? gate.tokens.join(' ') : sentence, siteSentences);
  }
  if (FIGURE.test(folded) && !quotedOnSite(folded, siteSentences)) {
    return refuse(sentence, 'a figure your site never states in these words: say it as the page does', sentence, siteSentences);
  }
  return { sentence, ok: true, evidence_from: 'site', checked: isChecked(folded) };
}

/** Every sentence of `text` against the site's own words (`sourceText`), and the receipts when there are any. */
export function checkCopy(text: string, site: SiteText, receipts: readonly ClaimReceipt[] = []): CopyVerdict {
  const parts = typeof site === 'string' ? [{ page: null as string | null, text: site }] : site;
  const sourceText = parts.map((p) => p.text).join('\n\n');
  const src = sourceOf(digits(sourceText));
  const siteSentences = parts.flatMap((p) => sentencesOf(p.text, p.page));
  const sentences = splitSentences(text).map((s) => onePiece(s, src, siteSentences, receipts));
  // How many sentences passed with nothing read: ok, but unread (limit).
  const unchecked = sentences.filter((s) => s.ok && s.checked === false).length;
  const first = sentences.find((s) => !s.ok);
  if (!first) return { ok: true, unchecked, sentences };
  const { sentence: _s, evidence_from: _e, checked: _c, ...verdict } = first;
  return { ...(verdict as ClaimVerdict & { reason?: string }), unchecked, sentences };
}
