/**
 * WHAT MAY SURVIVE CONTACT WITH THE PAGE (S21).
 *
 * `content-draft.ts` decides what to ask the model for and stores the answer;
 * this decides what is allowed through. It is the half that enforces the
 * lane's one promise — the copy is the page's own facts, rephrased — so every
 * rule here refuses rather than repairs: a block that would need a fact the
 * page never carried is dropped with its reason, never cut down or patched
 * into something nobody wrote.
 *
 * Split out when the draft file crossed the 500-line house rule under S21.
 */

import {
  BANNED, DESCRIPTION_MAX, TITLE_MAX,
  type DraftBlocks, type Dropped, type PageFacts,
} from './content-draft.ts';

const NUMERAL = /\d+(?:[.,]\d+)*/g;

/**
 * One numeral, normalised for comparison.
 *
 * A COMMA IS A THOUSANDS SEPARATOR AND A FULL STOP IS A DECIMAL POINT. Both
 * used to be stripped, which made "2.5" and "25" the same string: a page
 * saying its fee is 2.5 per cent would accept a draft saying 25 per cent,
 * which is a different claim about the owner's money. "1,234" and "1234" are
 * the same number and still compare equal.
 */
function normaliseNumeral(raw: string): string {
  const withoutThousands = raw.replace(/,/g, '');
  // A trailing ".00" is the same number; anything else after the point is not.
  return withoutThousands.replace(/\.0+$/, '');
}

/** The numerals a page said, normalised. */
function numeralsIn(...parts: Array<string | null | undefined>): Set<string> {
  const out = new Set<string>();
  for (const p of parts) for (const m of (p ?? '').matchAll(NUMERAL)) out.add(normaliseNumeral(m[0]));
  return out;
}

function unsaidNumerals(text: string, said: Set<string>): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(NUMERAL)) {
    if (!said.has(normaliseNumeral(m[0]))) out.push(m[0]);
  }
  return out;
}

function bannedIn(text: string): string | null {
  const lower = text.toLowerCase();
  for (const w of BANNED) {
    const re = new RegExp(`(^|[^a-z0-9])${w.replace(/[#.*+?^${}()|[\]\\-]/g, '\\$&')}([^a-z0-9]|$)`, 'i');
    if (re.test(lower)) return w;
  }
  return null;
}

/** Does the page itself use this word AS A WORD? `includes` let "misleading"
 *  unlock "leading" and "bestseller" unlock "best". */
function saysAsWord(haystack: string, word: string): boolean {
  const re = new RegExp(`(^|[^a-z0-9])${word.replace(/[#.*+?^${}()|[\]\-]/g, '\$&')}([^a-z0-9]|$)`, 'i');
  return re.test(haystack.toLowerCase());
}

/**
 * Is this line QUOTING the page's use of the word, or re-aiming it?
 *
 * The owner's own words may come back to him. What may not happen is his
 * adjective being lifted off one sentence and pointed at a claim he never
 * made — so the three-word window around the word has to be on the page as
 * well, not just the word itself.
 */
function quotesThePage(text: string, banned: string, pageWords: string): boolean {
  if (!saysAsWord(pageWords, banned)) return false;
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const at = words.findIndex((w) => w.replace(/[^a-z0-9]/g, '') === banned.toLowerCase());
  if (at === -1) return saysAsWord(pageWords, banned);
  const window = words.slice(Math.max(0, at - 1), at + 2).join(' ').replace(/[^a-z0-9 ]/g, '');
  const page = pageWords.toLowerCase().replace(/[^a-z0-9 ]/g, '');
  return page.includes(window);
}

/** Why a block is refused, or null when it stands. */
function refuse(text: string, said: Set<string>, max?: number, pageWords?: string): string | null {
  const unsaid = unsaidNumerals(text, said);
  if (unsaid.length) return `carries a figure the page never said: ${unsaid.join(', ')}`;
  const banned = bannedIn(text);
  // THE BAN IS ON OUR VOICE, NOT THE OWNER'S — but the exemption has to
  // source the CLAIM, not the word. Two ways the loose version was wrong:
  //
  //   A substring test let a page saying "misleading" unlock "leading", and
  //   "bestseller" unlock "best". So the page is matched with the same
  //   word-boundary rule the ban itself uses.
  //
  //   One occurrence anywhere unlocked the word everywhere: a testimonial
  //   saying "best service we've had" would license a TITLE reading "the
  // [removed when published: a note that named a real site or a private business detail]
  //   never made, which is exactly what voice.md forbids. So the phrase
  //   around the word must appear on the page too.
  if (banned && !quotesThePage(text, banned, pageWords ?? '')) {
    return `uses "${banned}", which this product does not say`;
  }
  if (max !== undefined && text.length > max) return `is ${text.length} characters; the most a result shows is ${max}`;
  return null;
}

/**
 * Check every block against the page. What survives is returned; what does
 * not is listed with its reason. A list block loses only the lines that fail.
 */
export function groundDraft(blocks: DraftBlocks, page: PageFacts): { blocks: DraftBlocks; dropped: Dropped[] } {
  // THE FINDINGS' OWN NUMBERS COUNT AS SAID. They are our measurements and
  // our thresholds — "keep it under 60 characters" is a fact we produced —
  // so a NEEDS line quoting one is not inventing anything about the business.
  const said = numeralsIn(
    page.text, page.title, page.description, page.h1, ...page.headings,
    ...page.issues.flatMap((issue) => [issue.title, issue.fix]),
  );
  const pageWords = [page.text, page.title, page.description, page.h1, ...page.headings]
    .filter(Boolean).join(' ');
  const dropped: Dropped[] = [];
  const out: DraftBlocks = { title: null, titleOptions: [], description: null, h1: null, outline: [], faq: [], needs: [] };

  const scalar = (block: 'title' | 'description' | 'h1', value: string | null, max?: number) => {
    if (value === null) return null;
    const why = refuse(value, said, max, pageWords);
    if (why) { dropped.push({ block, reason: `${block} ${why}` }); return null; }
    return value;
  };
  out.title = scalar('title', blocks.title, TITLE_MAX);
  // AN OPTION AN OWNER CAN PICK IS AN OPTION THAT SHIPS (S22), so every
  // alternate is held to the rule the title is held to. One that fails is
  // dropped from the choice with its reason, not quietly shown.
  //
  // THE TITLE IS OPTION ONE and was already judged above. Running it through
  // here again would report one bad line twice — the same refusal under two
  // headings, which reads as two problems.
  if (out.title) out.titleOptions.push(out.title);
  for (const option of blocks.titleOptions ?? []) {
    if (option === blocks.title) continue;
    const why = refuse(option, said, TITLE_MAX, pageWords);
    if (why) dropped.push({ block: 'title', reason: `the title option "${option}" ${why}` });
    else out.titleOptions.push(option);
  }
  out.description = scalar('description', blocks.description, DESCRIPTION_MAX);
  out.h1 = scalar('h1', blocks.h1);
  for (const line of blocks.outline) {
    const why = refuse(line.text, said, undefined, pageWords);
    if (why) dropped.push({ block: 'outline', reason: `outline line "${line.text}" ${why}` });
    else out.outline.push(line);
  }
  for (const pair of blocks.faq) {
    const why = refuse(`${pair.q} ${pair.a}`, said, undefined, pageWords);
    if (why) dropped.push({ block: 'faq', reason: `FAQ "${pair.q}" ${why}` });
    else out.faq.push(pair);
  }
  for (const need of blocks.needs) {
    const why = refuse(need.change, said, undefined, pageWords);
    if (why) dropped.push({ block: 'needs', reason: `the line for "${need.finding}" ${why}` });
    else out.needs.push(need);
  }
  return { blocks: out, dropped };
}

/**
 * THE SOURCE SENTENCE BEHIND EVERY LINE (S21).
 *
 * The lane's whole claim is that it rephrases the page and adds nothing. This
 * is what makes that checkable line by line: each written line is matched to
 * the sentence on the page it was written from, and the review shows the two
 * side by side.
 *
 * A REF IS EVIDENCE, SO A WEAK MATCH IS NO MATCH. Attaching the nearest
 * sentence to a line that shares nothing with it would make the citation
 * itself the invention — worse than no citation, because it looks like proof.
 * Below the floor the ref is null and the review says the line has no source
 * sentence, which is a fact the owner can act on.
 *
 * MATCHED, NOT QUOTED BY THE MODEL. The model is not asked to cite itself: a
 * model that invents a line will invent its citation with it. This is our own
 * arithmetic over the page's text.
 */
export interface SourceRef {
  text: string;
  /** The page sentence this line was written from, or null. */
  sentence: string | null;
  /** How much of the line's vocabulary that sentence carries, 0–1. */
  overlap: number;
}

/** Words worth matching on — the ones that carry the meaning. */
function contentWords(text: string): Set<string> {
  const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'at', 'is', 'are',
    'we', 'you', 'your', 'our', 'it', 'this', 'that', 'with', 'by', 'from', 'as', 'be']);
  return new Set(
    String(text).toLowerCase().split(/[^a-z0-9]+/i).filter((w) => w.length > 2 && !STOP.has(w)),
  );
}

/** Below this, the sentence does not support the line and the ref is null. */
const REF_FLOOR = 0.4;

function sentencesOf(page: PageFacts): string[] {
  return String(page.text ?? '')
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
}

/**
 * A RATIO ALONE INVERTS WITH LENGTH, and both ends of that were wrong.
 *
 * A two-word title matched a sentence on the strength of one shared word —
 * 1 of 2 is 0.5, over the floor — which is a coincidence dressed as a
 * citation. Meanwhile a faithful nine-word FAQ answer drawn from TWO page
 * sentences scored a third against each one separately and came back with no
 * ref at all, so the block where invention actually lives was the block with
 * nothing to check it against.
 *
 * So: an absolute floor of two shared words as well as the ratio, and a
 * two-sentence window, because a sentence written from two is still written
 * from the page.
 */
const MIN_SHARED_WORDS = 2;

function sharedWith(want: Set<string>, sentence: string): number {
  const has = contentWords(sentence);
  let shared = 0;
  for (const word of want) if (has.has(word)) shared += 1;
  return shared;
}

function refFor(line: string, sentences: string[]): SourceRef {
  const want = contentWords(line);
  if (want.size === 0) return { text: line, sentence: null, overlap: 0 };
  let best = { sentence: null as string | null, overlap: 0, shared: 0 };
  // Each sentence on its own, then each adjacent PAIR: a line written from
  // "Ready the same day." and "Bring your passport." belongs to both.
  const windows: string[] = [...sentences];
  for (let i = 0; i + 1 < sentences.length; i += 1) windows.push(`${sentences[i]} ${sentences[i + 1]}`);
  for (const window of windows) {
    const shared = sharedWith(want, window);
    const overlap = shared / want.size;
    if (overlap > best.overlap) best = { sentence: window, overlap, shared };
  }
  const stands = best.overlap >= REF_FLOOR && best.shared >= MIN_SHARED_WORDS;
  return {
    text: line,
    sentence: stands ? best.sentence : null,
    overlap: Number(best.overlap.toFixed(2)),
  };
}

export interface SourceRefs {
  title: SourceRef | null;
  description: SourceRef | null;
  h1: SourceRef | null;
  outline: SourceRef[];
  faq: SourceRef[];
}

export function sourceRefs(blocks: DraftBlocks, page: PageFacts): SourceRefs {
  const sentences = sentencesOf(page);
  const one = (value: string | null) => (value === null ? null : refFor(value, sentences));
  return {
    title: one(blocks.title),
    description: one(blocks.description),
    h1: one(blocks.h1),
    outline: blocks.outline.map((line) => refFor(line.text, sentences)),
    // The ANSWER is the part that must come from the page; the question is
    // the searcher's, not the owner's.
    faq: blocks.faq.map((pair) => refFor(pair.a, sentences)),
  };
}

/**
 * ARE THESE TWO URLS THE SAME SITE (S23)?
 *
 * `www.example.com` and `example.com` are one site to everyone except a
 * string comparison. The workspace stores whichever address the owner typed
 * and the crawl stores whichever one the site actually redirects to, so a
 * lane that matched them exactly told him the page it had just crawled was
 * not in the crawl.
 *
 * ONLY `www` IS FOLDED. A subdomain is a different site — shop.example and
 * blog.example are not interchangeable — and treating them as one would be
 * the same mistake pointing the other way.
 */
export function sameSite(a: string, b: string): boolean {
  const host = (url: string): string | null => {
    try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); }
    catch { return null; }
  };
  const left = host(a);
  return left !== null && left === host(b);
}
