// App touch-ups #11 (2026-10-12) — THE GATE ON EVERYTHING THE BRIEF'S MODEL WRITES.
//
// The brief's model writes a title, meta, outline, FAQ questions, body text and
// FAQ answers. The model narrates; it never supplies a fact about the business.
// So every line it writes is checked against the SOURCE — the site's own crawled
// page text and the owner's seo_site_context. Body sentences and answers that
// carry a figure, price, time, percentage, guarantee, credential, superlative,
// address or name the source never said are REPLACED by a visible
// "[Fill in: …]" slot the owner has to fill; a title, meta, outline line or
// question that does is dropped (a body heading becomes a slot, a failed H1 the
// page-title slot). Refuse, never repair: a rejected sentence is not trimmed
// into something nobody wrote.
//
// Same rules as the content lane's gate (apps/connect-server/lib/content-checks.ts
// — a numeral not in the source refuses; "2.5" and "25" differ, "1,234" and
// "1234" do not; a claim counts as said only when its phrase is on the page).
// That module is TypeScript in another app and is not importable from this
// server, so the rules are restated here, pure, and pinned by
// tests/seo-draft-gate.test.ts and tests/seo-room-opportunities-drafts.test.ts.
//
// Fix rounds 1–2 (review probes): Unicode digits and keycap emoji fold to
// ASCII; number words, ordinals and multipliers; a figure next to a unit or
// price word must appear WITH that neighbour; time phrases ("a week", "one
// hour"); addresses must appear verbatim; credentials and superlatives must
// appear as the same phrase; Arabic-script sentences must appear whole; names
// are capitalised words that are neither in the source, the search, nor the
// common-word list (seo-common-words.mjs) — in headings too.
//
// Known limits: a brand that is also an everyday word ("Apple") passes at the start of a sentence, and so does an
// opener before an irregular past or an unlisted adverb not in -ly ("Trace sold …", "Trace seldom sells …"); a brand
// written in lowercase is not seen as a name at all. This is the net under the prompt's instruction, not a grounding model.
// Pure: no I/O.
import { isCommonWord, OPENER_WORDS } from './seo-common-words.mjs';
import {
  NUMERAL, NUMBER_WORD, DISCOURSE, MULTIPLIER, UNIT, CURRENCY, CURRENCY_WORD, PERCENT, NEAR_BEFORE, PRICE_BEFORE,
  TIME_BEFORE, TIME_UNIT, NEAR_AFTER, CLAIMS, HEADING_TOPIC, NEEDS_NEXT, CLAIM_WORD, DOC_WORD,
  PLATFORM, isSuperlative, TECH_ACRONYM, PREFIX, RETURNS_NEAR, PRICE_NOUN, WORD_LEVEL, figuresOwned, priceNegationUnsaid, CHARGE_WORD, priceStated,
  SCALE, PHRASE_CLAIMS, MINUTE_PHRASE, SERVICE_CONTEXT, SPOKEN_ADDRESS, INTERROGATIVE, FIRST_PERSON, DAY_PHRASE,
  DAY_CONTEXT, ADDRESS, ARABIC, TODAY, READER_CLAUSE, READER_CLAUSE_ANY, PRODUCT_WORD, HYPHENS, YOUR_DEALINGS, COMPARE, THAN_NAME, FILE_NAME, PLACEHOLDER_HOST,
  INLINE_ORDINAL, MOST_NEUTRAL, TOPIC_CLAIM, LIST_COUNT, DIRECTIVE, HERE_BUSINESS, NUMBER_VALUE, QUIET_AFTER, CONDITIONAL, listRun, claimNext,
  HTML_HEADING_TAG, markupFigure, clauseEndFirst, READER_VERB, readerLine
} from './seo-draft-gate-words.mjs';
// The gate's kinds in the owner's words, kept in their own file to hold this one within 500 lines; exported here too.
import { GATE_REASON } from './seo-draft-gate-reasons.mjs';
export { GATE_REASON };

/** seo-flow-briefs.mjs PROMISE_RE, restated (that module pulls in the crawler client); a test pins the two equal. */
export const PROMISE_RE = /\b(you will rank|guarantee[sd]?|#\s?1 in|rank (number one|#?1|first)|more traffic by|top of google)\b/i;

export const FILL_RE = /\[Fill in: [^\]]*\]/g;
export const H1_SLOT = '[Fill in: your page title]';

const SLOT = {
  price: '[Fill in: your price]',
  percent: '[Fill in: the real figure]',
  time: '[Fill in: your timing or hours]',
  guarantee: '[Fill in: your guarantee or returns terms]',
  policy: '[Fill in: your delivery or returns terms]',
  claim: '[Fill in: a claim you can back up]',
  numeral: '[Fill in: the real figure]',
  name: '[Fill in: the name or place]',
  arabic: '[Fill in: this line in your own words]',
};
// Audit #3 (owner 2026-10-20): the slot words fit the kind of site — a SaaS fills in a plan price or trial terms,
// a service its fee or booking terms; delivery and returns words are for shops (and sites of no known type).
const SLOT_BY_TYPE = {
  saas: { price: '[Fill in: your plan price]', policy: '[Fill in: your trial or cancellation terms]', guarantee: '[Fill in: your refund or uptime terms]' },
  service: { price: '[Fill in: your fee]', policy: '[Fill in: your booking or cancellation terms]', guarantee: '[Fill in: your guarantee]' },
  lead_gen: { price: '[Fill in: your fee]', policy: '[Fill in: your booking or cancellation terms]', guarantee: '[Fill in: your guarantee]' },
  content: { price: '[Fill in: the real price]', policy: '[Fill in: the real terms]', guarantee: '[Fill in: the real terms]' },
};
export const slotFor = (kind, siteType = null) => SLOT_BY_TYPE[siteType]?.[kind] ?? SLOT[kind] ?? SLOT.claim;
/** Delivery words describe a shop's terms; on any other known type they describe the product ("it delivers a report"). */
const SHOP_ONLY_POLICY = /^(ship|ships|shipping|shipped|deliver|delivers|delivered|delivery|deliveries|worldwide|international|internationally|nationwide|pickup)$/;
const ORDER = ['price', 'percent', 'time', 'guarantee', 'policy', 'claim', 'numeral', 'name', 'arabic'];


export const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}%\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
const numeral = (raw) => raw.replace(/,/g, '').replace(/\.0+$/, '');

/**
 * Every Unicode decimal digit to ASCII, Arabic separators and percent sign to
 * ours, full-width forms through NFKC, keycap emoji (0️⃣–9️⃣, 🔟) to digits.
 * [removed when published: a note that named a real site or a private business detail]
 * 0 (Unicode 17, checked over every code point), so a digit's value is its
 * offset from the run's start, mod 10 — right for the 20- and 50-long runs too.
 */
export function fold(text) {
  return String(text ?? '').normalize('NFKC').replace(HYPHENS, '-')
    .replace(/\u{1F51F}/gu, '10').replace(/([0-9#*])️?⃣/g, '$1')
    .replace(/٫/g, '.').replace(/٬/g, ',').replace(/٪/g, '%')
    .replace(/\p{Nd}/gu, (ch) => {
      if (ch >= '0' && ch <= '9') return ch;
      const at = ch.codePointAt(0);
      let start = at;
      while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start -= 1;
      return String((at - start) % 10);
    });
}

const tokensOf = (text) => fold(text).toLowerCase().split(/\s+/).map((t) => t.replace(/^[("'“‘[]+|[)"'”’\].,;:!?]+$/g, '')).filter(Boolean);
const singular = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/**
 * CVL-388 (owner bug 2026-10-22, /demo): the crawler stores a page's text with its pieces run together
 * [removed when published: a note that named a real site or a private business detail]
 * page were not words here. The pieces apart, read beside the text as stored: a word glued to a figure, or a
 * [removed when published: a note that named a real site or a private business detail]
 */
const apart = (text) => text.replace(/(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\d)|(?<=\d%?)(?=\p{L})/gu, ' ');

/** The source, prepared once: its words, raw tokens, token pairs, numerals and lowercased text. */
export function sourceOf(...parts) {
  const stored = fold(parts.flat().filter(Boolean).map(String).join('\n'));
  const said = new Set();
  for (const m of stored.matchAll(NUMERAL)) said.add(numeral(m[0]));
  // Read apart, never joined: a phrase or pair across the seam of the two is on neither (review #1465 item 6).
  const texts = apart(stored) === stored ? [stored] : [stored, apart(stored)];
  const flat = ` ${texts.map(norm).join(' \u0001 ')} `;
  const pairs = new Set();
  const toks = texts.flatMap((t) => { const k = tokensOf(t); for (let i = 0; i + 1 < k.length; i++) pairs.add(`${k[i]} ${k[i + 1]}`); return k; });
  const words = new Set(flat.trim().split(' '));
  return { flat, words, said, raw: ` ${texts.join(' \u0001 ').toLowerCase()} `, tokens: new Set(toks), pairs };
}

const asSource = (s) => (s && typeof s === 'object' && !Array.isArray(s) && s.said ? s : sourceOf(s ?? ''));
const inSource = (src, w) => src.words.has(w) || src.words.has(singular(w));
const saidPhrase = (src, phrase) => src.flat.includes(` ${norm(phrase)} `);

/**
 * Why one line may not stand (a slot kind), or ok. Slots the model wrote are
 * judged separately (gateSlot). `heading: true` is for titles, outline lines,
 * body headings and questions; `keyword` is the search, whose words a heading
 * may use.
 */
const LIST_MARK = /^\s*(?:\(?\d{1,2}[.)]|[-•*–])\s+/;
const MD_LINK = /\[([^\]]+)\]\((?:https?:\/\/|\/)[^)\s]*\)/g;
/** Review #2308: a reader's clause counts only after a word of its own clause (never an opening "If you … " with no
 *  comma, which runs into the business's clause), and never right after and/but/so/or, where the business speaks again. */
const readerMidClause = (before) => /[^\s,;:—–]\s*$/.test(before) && !/\b(?:and|but|so|or)\s*$/i.test(before);

/**
 * @param {string} sentence
 * @param {unknown} source
 * @param {{ heading?: boolean, keyword?: string, siteType?: string | null, brand?: string[] | null, listSize?: number }} [options]
 *   `brand` (whoOf): the business's own names; `listSize`: the list items that follow a line's colon (gateText).
 */
export function gateSentence(sentence, source, { heading = false, keyword = '', siteType = null, brand = null, listSize = 0, about = '', listItem = false } = {}) {
  const src = asSource(source);
  // "1) Enter your keyword": the step number is how a list is written, never a figure about the business.
  // Audit #10 (Pane 6): a markdown link is judged by its words; checkLinks (seo-flow-brief-extras.mjs) runs after the
  // gate and unlinks any address that is not one of the site's crawled pages.
  const text = fold(String(sentence).replace(FILL_RE, ' ').replace(MD_LINK, '$1')).replace(LIST_MARK, '');
  // A searcher's question names a topic; a question about "our" offer is a claim in a question's clothes.
  const question = heading && /\?\s*$/.test(text) && INTERROGATIVE.test(text) && !FIRST_PERSON.test(text);
  const topicLine = heading && !question && !FIRST_PERSON.test(text);
  // CVL-544: a line is about the business when it says we/our, names the brand, speaks of the reader's dealings with it,
  // compares, or says "this tool / here" (round 3). Review #1794 round 3 (fallback): a rival's figure is never
  // passed — it is checked like any other line, so a price or figure no studied text of ours says is a fill-in.
  const ofBusiness = (t) => FIRST_PERSON.test(t) || YOUR_DEALINGS.test(t) || COMPARE.test(t) || THAN_NAME.test(t) || HERE_BUSINESS.test(t) || (brand ?? []).some((n) => n && ` ${norm(t)} `.includes(` ${n} `));
  const business = ofBusiness(text);
  const allowed = new Set(norm(fold(keyword)).split(' ').filter(Boolean));
  // A ranking promise is dropped outright; "guarantee" is judged below as a claim the site may have made.
  const promise = text.match(PROMISE_RE);
  if (promise && !/^guarantee/i.test(promise[0])) return { ok: false, kind: 'promise' };
  const found = new Set();
  // S3a: the words that failed, when ONLY names or bare numbers did — then just those words become
  // a slot, not the whole sentence. `whole` marks a failure no single word carries.
  const tokens = [];
  let whole = false;

  // Arabic script: only a sentence the site itself wrote, whole.
  if (ARABIC.test(text) && !saidPhrase(src, text)) found.add('arabic');

  // Addresses and emails: verbatim in the source, or a name slot.
  // CVL-544: a file name ("robots.txt") or a placeholder ("https://example.com/robots.txt") is not an address.
  for (const m of text.matchAll(ADDRESS)) {
    const a = m[0].toLowerCase().replace(/[.,;:!?]+$/, '');
    if (!FILE_NAME.test(a) && !PLACEHOLDER_HOST.test(a) && !src.raw.includes(a)) { found.add('name'); whole = true; }
  }
  for (const m of text.toLowerCase().matchAll(SPOKEN_ADDRESS)) if (!saidPhrase(src, m[0])) { found.add('name'); whole = true; }
  const plain = listRun(text.replace(ADDRESS, ' '), (w) => isCommonWord(w) || OPENER_WORDS.has(w.toLowerCase())).replace(INLINE_ORDINAL, '$1');
  const lower = plain.toLowerCase();
  const relaxed = !ofBusiness(text.replace(/^\s*instead of\b/i, '')) && readerLine(text); // CVL-992: an instruction's counts and hours are no claim; a figure or credential still is

  // Figures: the number in the source, and — beside a unit or price word — WITH that word.
  const toks = tokensOf(plain);
  const scales = new Set([...src.tokens].filter((t) => SCALE.test(t)).map((t) => t.replace(/^\d+/, '')));
  toks.forEach((t, i) => {
    if (!/\d/.test(t) || markupFigure(toks, i, business)) return; // CVL-544 r4: "H1s", "soft 404s"
    if (SCALE.test(t) && scales.has(t.replace(/^\d+/, ''))) return;
    for (const m of t.matchAll(NUMERAL)) if (!src.said.has(numeral(m[0]))) { found.add('numeral'); tokens.push(m[0]); }
    if (/[^\d.,]/.test(t) && !src.tokens.has(t) && !(/^\d+-points?$/.test(t) && /^scores?$/.test(toks[i + 1] ?? '') && new RegExp(`(?:score|scored|rated) out of ${parseInt(t, 10)}(?![\\d.,]\\d|\\d)`).test(src.raw))) { found.add(/am|pm|:/.test(t) || /^\d{1,2}\/\d{1,2}$/.test(t) ? 'time' : 'numeral'); whole = true; } // 9am, 24/7, 10:00, 20%, $500 (CVL-995: "200/500" is no time); CVL-792: "a 100-point score" is "a score out of 100"
    const before = toks[i - 1] ?? '';
    const after = toks[i + 1] ?? '';
    // QA-113: "trusted by 500 stores" counts things; "by" before a figure is a deadline only with a time unit near it.
    const counts = before === 'by' && /^\p{L}/u.test(after) && ![after, toks[i + 2] ?? ''].some((n) => TIME_UNIT.test(n));
    if (NEAR_BEFORE.test(before) && !src.pairs.has(`${before} ${t}`)) found.add(PRICE_BEFORE.test(before) ? 'price' : TIME_BEFORE.test(before) && !counts ? 'time' : 'numeral');
    if (NEAR_AFTER.test(after) && !src.pairs.has(`${t} ${after}`)) found.add(TIME_UNIT.test(after) ? 'time' : 'numeral');
  });
  const words = norm(plain).split(' ').filter(Boolean);
  const discourse = DISCOURSE.test(plain);
  // CVL-544: "want three quick answers:" counts the list that follows; never first person, a time or a price.
  // Round 3: never on a line about the business, and only when that many items follow (gateText counts them).
  const counted = business ? new Set() : new Set([...lower.matchAll(LIST_COUNT)]
    .filter((m) => !m.groups.mid.split(/\s+/).some((x) => CURRENCY_WORD.test(x)) && NUMBER_VALUE[m.groups.n] === listSize).map((m) => m.groups.n));
  // "today" in an opening "If you … today," clause is the reader's; every other "today" is a time the business gives.
  const reader = !FIRST_PERSON.test(text) && READER_CLAUSE.exec(text);
  const readerWords = reader ? norm(reader[0]).split(' ').length : 0;
  // CVL-544 r3: or every today/tonight sits in a reader's "if you …" clause later in the line (no we/our).
  const todays = (lower.match(/\b(?:today|tonight)\b/g) ?? []).length;
  const readerToday = todays > 0 && !FIRST_PERSON.test(text)
    && [...text.matchAll(READER_CLAUSE_ANY)].filter((m) => readerMidClause(text.slice(0, m.index))).reduce((n, m) => n + (m[0].match(/\b(?:today|tonight)\b/gi) ?? []).length, 0) === todays;
  words.forEach((w, i) => {
    if (!NUMBER_WORD.test(w) || src.words.has(w) || relaxed || (!business && clauseEndFirst(w, lower))) return; // r4: "Safety first:"
    if (i === 0 && discourse) return;
    if (counted.has(w) && ![words[i + 1], words[i + 2]].some((n) => UNIT.test(n ?? '') || TIME_UNIT.test(n ?? ''))) return;
    if (MULTIPLIER.test(w) && !UNIT.test(words[i + 1] ?? '') && !UNIT.test(words[i + 2] ?? '')) return;
    if (NUMBER_VALUE[w] <= 10 && ((words[i + 1] === 'ways' && words[i + 2] === 'to' && /:\s*$/.test(text)) || (!business && lower.includes(`${w} things:`)))) return;
    found.add('numeral');
    whole = true;
  });
  const hasFigure = found.has('numeral') || toks.some((t) => /\d/.test(t) && !(SCALE.test(t) && scales.has(t.replace(/^\d+/, ''))));
  if (CURRENCY.test(plain) && ((found.size && hasFigure) || !figuresOwned(text, src.raw, about))) found.add('price'); // CVL-749: whose price
  if (found.size && hasFigure && PERCENT.test(plain)) found.add('percent');
  if (PERCENT.test(plain) && !/\d/.test(plain) && !src.flat.includes(' per')) found.add('percent');

  // Whole-phrase claims: verbatim from the source or refused.
  const promiseContext = DAY_CONTEXT.test(lower) || SERVICE_CONTEXT.test(lower);
  for (const [re, kind] of PHRASE_CLAIMS) for (const m of lower.matchAll(re)) {
    if (saidPhrase(src, m[0])) continue;
    // CVL-544 r2: "if a week is quiet" is a condition; "ready in a week", "we reply within an hour" are promises.
    if (kind === 'time' && !promiseContext && CONDITIONAL.test(lower.slice(0, m.index).trim().split(/\s+/).pop() ?? '') && QUIET_AFTER.test(lower.slice(m.index + m[0].length))) continue;
    // CVL-544: "the most specific block applies" is how-to; "the most trusted" is a claim on any page.
    if (!business && m[0] === 'the most' && MOST_NEUTRAL.test(lower.slice(m.index + m[0].length).trim().split(/\s+/)[0] ?? '')) continue;
    found.add(kind);
  }
  if (DAY_CONTEXT.test(lower)) for (const m of lower.matchAll(DAY_PHRASE)) if (!saidPhrase(src, m[0])) found.add('time');
  if (SERVICE_CONTEXT.test(lower)) for (const m of lower.matchAll(MINUTE_PHRASE)) if (!saidPhrase(src, m[0])) found.add('time');

  // Claim words: the word and its neighbour in the source. A heading's topic
  // nouns ("Delivery", "Prices") and a question's words are not promises.
  const productless = siteType === 'saas' || siteType === 'content'; // CVL-544: no shop's provenance words
  words.forEach((w, i) => { if (CHARGE_WORD.test(w) && priceNegationUnsaid(text, w, src.raw)) found.add('price'); // CVL-749 review
    for (const [kind, list] of Object.entries(CLAIMS)) {
      if (!list.test(w) || (relaxed && /^(hours|daily|overnight)$/.test(w))) continue; // CVL-992: a fee, "same day" stay claims (CVL-749)
      if (kind === 'price' && priceNegationUnsaid(text, w, src.raw)) { found.add('price'); continue; } if (kind === 'price' && PRICE_NOUN.test(w) && !hasFigure) continue; // CVL-749
      if (kind === 'policy' && siteType && siteType !== 'shop' && SHOP_ONLY_POLICY.test(w)) continue;
      if (kind === 'guarantee' && productless && PRODUCT_WORD.test(w)) continue;
      if (TODAY.test(w) && (i < readerWords || readerToday)) continue;
      if ((w === 'exchange' || w === 'exchanges') && ![words[i - 2], words[i - 1], words[i + 1], words[i + 2]].some((n) => RETURNS_NEAR.test(n ?? ''))) continue;
      const topic = topicLine && HEADING_TOPIC.test(w);
      if (question || topic) { if (kind === 'guarantee' && !topic && !src.words.has(w)) found.add(kind); continue; }
      if (NEEDS_NEXT[w] && !NEEDS_NEXT[w].test(words[i + 1] ?? '')) continue;
      // CVL-544 r2: only a question not about the business, "did rankings move the same week …?"; same day / hour: always.
      if (w === 'same' && words[i - 1] === 'the' && words[i + 1] === 'week' && !business && !promiseContext && /\?\s*$/.test(text)) continue;
      // Owner 2026-10-19: a heading is a few words, not a sentence, so its claim word needs only to be one the site
      // itself uses ("Free, quick spot checks" on a site that says free); "Free Shipping Worldwide" on one that never
      // says free still fails.
      if (heading && inSource(src, w)) continue;
      if (w === 'free' && words[i - 1] && lower.includes(`${words[i - 1]}-free`)) continue; // "conflict-free" is a credential, judged below
      // Owner 2026-10-20: "free" is a plan fact when the site's own pages say free ("The free checker is free").
      if (WORD_LEVEL.test(w) && inSource(src, w)) continue;
      if ((w === 'return' || w === 'returns') && ![words[i - 2], words[i - 1], words[i + 1], words[i + 2]].some((n) => RETURNS_NEAR.test(n ?? ''))) continue;
      const phrase = words[i + 1] ? `${w} ${words[i + 1]}` : `${words[i - 1] ?? ''} ${w}`.trim();
      if (!saidPhrase(src, phrase) || (kind === 'price' && !priceStated(words, i, text, src.raw))) found.add(kind); // CVL-749: stated
    }
    // Credentials and superlatives: the same phrase in the source, not just the word.
    if (DOC_WORD.test(w) && !src.words.has(w)) found.add('claim');
    // CVL-544: a searcher's question ("What is the best free web analytics tool?") and a heading's topic noun ("Plans,
    // trial and integrations") claim nothing; a question about the business ("Is Acme the best…?") still does.
    const credential = (CLAIM_WORD.test(w) && !(productless && PRODUCT_WORD.test(w))) || isSuperlative(w);
    if (credential && !(question && !business) && !(topicLine && TOPIC_CLAIM.test(w) && words[i + 1] !== 'with')) {
      const phrase = words[i + 1] ? `${w} ${words[i + 1]}` : `${words[i - 1] ?? ''} ${w}`.trim();
      if (!saidPhrase(src, phrase)) found.add('claim');
    }
  });

  // Names: capitalised words and acronyms that are not in the source, the
  // search, or the common-word list. A sentence's first word is a name only
  // when it is uncommon, or another capitalised word follows it.
  // Owner 2026-10-20: split on spaces and dashes, never inside a hyphenated word ("Re-run" was read as a name "Re").
  const raw = plain.trim().split(/[\s–—/]+|\s-\s/).filter(Boolean);
  const bare = (tok) => tok.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').replace(/['’].*$/, '');
  raw.forEach((tok, i) => {
    const w = bare(tok);
    if (w.length < 2) return;
    const lw = w.toLowerCase();
    if (inSource(src, lw) || allowed.has(lw) || allowed.has(singular(lw)) || CURRENCY_WORD.test(lw) || PLATFORM.test(lw) || TECH_ACRONYM.test(lw) || DIRECTIVE.test(lw) || HTML_HEADING_TAG.test(lw)) return;
    const parts = lw.split('-');
    if (parts.length > 1 && parts.every((p, k) => inSource(src, p) || allowed.has(p) || isCommonWord(p) || (k > 0 && /ed$/.test(p) && OPENER_WORDS.has(p.replace(/d$/, ''))) || TECH_ACRONYM.test(p) || PLATFORM.test(p) || (k < parts.length - 1 && PREFIX.test(p)))) return;
    if (/^\p{Lu}{2,}$/u.test(w)) { found.add('name'); tokens.push(w); return; }
    if (!/^\p{Lu}/u.test(w)) return;
    const next = bare(raw[i + 1] ?? '');
    // CVL-544 r2: an acronym after a question word ("Which URLs …") is no name; "Copy AI is free." still is.
    const nl = next.toLowerCase();
    const nextCapital = /^\p{Lu}/u.test(next) && !/[.!?:]$/.test(tok) && !inSource(src, nl) && !(TECH_ACRONYM.test(nl) && INTERROGATIVE.test(lw));
    // CVL-992: capitalised by place, not about the business: an instruction's verb; a list item's first word the brief's visible prose writes in lower case (src.everyday).
    const item = (i === 0 && (listItem || LIST_MARK.test(fold(String(sentence))))) || /^[-•*–—]$/.test(raw[i - 1] ?? '');
    if (!business && !/^\p{Lu}/u.test(next) && ((item && lw.split('-').every((p) => src.everyday?.has(p) || src.everyday?.has(singular(p)))) || ((item || i === 0 || /[.!?]$/.test(raw[i - 1] ?? '')) && READER_VERB.test(lw)))) return;
    if (heading) { if (!isCommonWord(lw)) { found.add('name'); tokens.push(w); } return; }
    const first = i === 0 || /[.!?:]$|^[-•*–—]$/.test(raw[i - 1] ?? ''); // CVL-544: "…two choices: - If …" opens a list item
    if (first && (isCommonWord(lw) ? !nextCapital : OPENER_WORDS.has(lw) && /^\p{Ll}/u.test(next) && !claimNext(next) && !/(?<!s)s$|ed$/.test(next))) return;
    found.add('name');
    tokens.push(w);
  });

  const kind = ORDER.find((k) => found.has(k));
  if (!kind) return { ok: true };
  const wordsOnly = !whole && tokens.length > 0 && [...found].every((k) => k === 'name' || k === 'numeral');
  return { ok: false, kind, tokens: wordsOnly ? [...new Set(tokens)] : null };
}

/** A model-written slot: its own words must pass the gate, or it becomes the standard slot for its kind. */
export function gateSlot(slot, source) {
  const inner = slot.replace(/^\[Fill in: /, '').replace(/\]$/, '');
  const g = gateSentence(inner, source);
  return g.ok ? slot : slotFor(g.kind === 'promise' ? 'claim' : g.kind);
}

/** Sentences, with the model's own slots held whole while splitting. */
export function sentences(text) {
  const slots = [];
  const held = String(text ?? '').replace(FILL_RE, (m) => { slots.push(m); return `\u0000${slots.length - 1}\u0000`; });
  return held.split(/(?<=[.!?])\s+|\n+/).map((s) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[Number(i)]).trim()).filter(Boolean);
}

/**
 * S3a: the model talking about its own instructions ("The SOURCE does not state …", "Based on the
 * source provided") is never owner copy; the sentence is dropped.
 */
const META_TALK_RE = /\b(based on|according to|per) the (source|provided (text|source|content))\b|\bthe (provided|given) (source|text)\b/i;
export const isMetaTalk = (s) => /\bSOURCE\b/.test(s) || META_TALK_RE.test(s);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HYPHEN_CLASS = '\\-\\u2010\\u2011\\u2012\\u2043\\uFE63\\uFF0D';
/** A token as a whole word, any of the writer's hyphens matching the plain one. */
const wordRe = (w) => new RegExp(`(?<![\\p{L}\\d${HYPHEN_CLASS}])${escapeRe(w).replace(/-/g, `[${HYPHEN_CLASS}]`)}(?![\\p{L}\\d${HYPHEN_CLASS}])`, 'u');

/**
 * One block of text through the gate: kept sentences (their slots checked), promises and meta-talk
 * dropped, and for the rest —
 *   `keep` (S3a): sentences a second opinion found the source supports stay as written;
 *   only a name or a bare number unsaid → just those words become a slot (S3a);
 *   anything else → the standard slot for why it failed.
 * `onReject(sentence, kind)` hears every rejected sentence (the grounding pass asks about them).
 * @param {string} text
 * @param {unknown} source
 * @param {{ keep?: Set<string> | null, onReject?: ((sentence: string, kind: string) => void) | null, keyword?: string, onOutcome?: ((o: any) => void) | null, siteType?: string | null }} [opts]
 */
export function gateText(text, source, opts = {}) {
  // CVL-482 1.8: line by line, so paragraphs, line breaks and list markers ("- ", "1. ") come back as written; the
  // marker stays outside the gated words, and a line the check empties goes with its marker.
  const src = asSource(source);
  const out = [];
  const lines = String(text ?? '').split('\n');
  for (const [n, line] of lines.entries()) {
    if (!line.trim()) { out.push(''); continue; }
    const [, marker = '', rest = line] = /^(\s*(?:[-*•]|\d{1,3}[.)])\s+)?([\s\S]*)$/.exec(line) ?? [];
    // Round 3: the list items that follow a line ending in a colon ("three quick answers:" then three "- " lines).
    const items = !/:\s*$/.test(rest) ? 0 : lines.slice(n + 1).findIndex((l) => !/^\s*(?:[-*•]|\d{1,3}[.)])\s+\S/.test(l));
    const gated = gateLineText(rest, src, { ...opts, followingItems: items < 0 ? lines.length - n - 1 : items, listItem: Boolean(marker) });
    if (gated) out.push(marker + gated);
  }
  // Blank lines the dropped ones left behind collapse to one paragraph break, and none at either end.
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

/** One line (no line breaks) through the gate: its sentences, joined by a space. */
function gateLineText(text, src, { keep = null, onReject = null, keyword = '', onOutcome = null, siteType = null, brand = null, followingItems = 0, about = '', listItem = false } = {}) {
  const out = [];
  const all = sentences(text);
  for (const [i, s] of all.entries()) {
    // Round 3: a list count is checked against the items that follow its colon ("three basics: 1) … 2) … 3) …").
    const colon = s.indexOf(':');
    const listSize = colon < 0 ? 0 : ([s.slice(colon + 1), ...all.slice(i + 1)].join(' ').match(/(?:^|\s)(?:\(?\d{1,2}\)|[-•])\s+\p{L}/gu) ?? []).length
      + (i === all.length - 1 && /:\s*$/.test(s) ? followingItems : 0);
    if (isMetaTalk(s)) { onOutcome?.({ sentence: s, kind: 'meta-talk', result: 'dropped' }); continue; }
    // The search's own words ("rankings" for "site ranking checker") are the topic, never a name.
    const g = gateSentence(s, src, { keyword, siteType, brand, listSize, about, listItem: listItem && i === 0 });
    if (g.ok) { out.push(s.replace(FILL_RE, (m) => gateSlot(m, src))); onOutcome?.({ sentence: s, result: 'kept' }); continue; }
    if (g.kind === 'promise') { onOutcome?.({ sentence: s, kind: 'promise', result: 'dropped' }); continue; }
    onReject?.(s, g.kind);
    if (keep?.has(s.trim())) { out.push(s); onOutcome?.({ sentence: s, result: 'kept' }); continue; }
    if (g.tokens) {
      const slot = slotFor(g.kind === 'numeral' ? 'numeral' : 'name');
      let t = s;
      // Whole words, any hyphen joining one ("Re-run"). CVL-544: a token not found as written (read from the folded
      // text) blanks the whole sentence rather than leave the word standing; every time it occurs is blanked.
      const found = g.tokens.every((w) => {
        const re = wordRe(w);
        const hit = re.test(t);
        t = t.replace(new RegExp(re.source, 'gu'), slot);
        return hit;
      });
      if (found) {
        out.push(t);
        onOutcome?.({ sentence: s, kind: g.kind, result: 'blanked', slot, words: g.tokens });
        continue;
      }
    }
    out.push(slotFor(g.kind, siteType));
    onOutcome?.({ sentence: s, kind: g.kind, result: 'blanked', slot: slotFor(g.kind, siteType) });
  }
  return out.join(' ');
}

/** CVL-544: the business's own names (brand terms, its host's label), normalised. Review #1794 round 3 (fallback): no
 *  rival's figure is ever passed, so there is no rival list here; a sourced-rival rule is a later PR. */
export const whoOf = (brand = []) => ({ brand: [...new Set((brand ?? []).map((b) => norm(fold(b))).filter(Boolean))] });

/** A heading-like line (title, outline, question): kept as written, or null. Slots are not headings. */
export function gateLine(line, source, { keyword = '', siteType = null, brand = null } = {}) {
  const s = String(line ?? '').trim();
  if (!s || /\[Fill in:/i.test(s)) return null;
  return gateSentence(s, source, { heading: true, keyword, siteType, brand }).ok ? s : null;
}

const SMALL = /^(a|an|and|as|at|by|for|from|in|into|of|on|or|the|to|vs|with)$/;
/* [removed when published: a note that named a real site or a private business detail] */
export const titleFromKeyword = (keyword) => norm(fold(keyword)).split(' ').filter(Boolean)
  .map((w, i) => (i > 0 && SMALL.test(w) ? w : w[0].toUpperCase() + w.slice(1))).join(' ');

export const countFillIns = (text) => (String(text ?? '').match(FILL_RE) ?? []).length;

/**
 * Everything the model wrote, through the gate.
 *   title, outline, FAQ questions → kept or dropped (heading rules); a failed
 *     H1 (outline[0]) becomes the page-title slot, never a promoted H2.
 *   meta → each sentence must pass, or the meta is dropped.
 *   body headings → kept, or the standard slot for why they failed.
 *   body text and FAQ answers → sentence by sentence, slots for what fails.
 * An FAQ pair whose question fails is dropped whole.
 * @param {{ title?: string, meta?: string, outline?: string[], questions?: string[], body?: { heading?: string, text?: string }[], faq?: { q: string, a: string }[] }} draft
 * @param {string} sourceText
 * @param {{ keyword?: string, keep?: Set<string> | null, onReject?: ((sentence: string, kind: string) => void) | null, fallbackMeta?: string | null, fallbackTitle?: string | null, names?: string[], siteType?: string | null, brand?: string[] | null }} [options]
 *   S3a: `keep` = sentences a second opinion found supported; `onReject` hears each rejected one;
 *   `fallbackMeta` = the page's own meta, used when the model's fails.
 */
export function gateDraft({ title, meta, outline, questions, body = [], faq = [] }, sourceText, { keyword = '', keep = null, onReject = null, fallbackMeta = null, fallbackTitle = null, names = [], siteType = null, brand = null } = {}) {
  // Audit #7: the site's brand terms, its rivals and the pages this brief studied are names it may use.
  const src = sourceOf(sourceText, (names ?? []).filter(Boolean).join('\n'));
  src.everyday = new Set([title, meta, ...(outline ?? []), ...(questions ?? []), ...body.flatMap((b) => [b.heading, b.text]), ...faq.flatMap((p) => [p.q, p.a])].join(' ').replace(/\]\([^)]*\)|\S*(?:https?:\/\/|www\.|@|\/)\S*/g, ' ').match(/(?<!\p{L})\p{Ll}+(?!\p{L})/gu)); // visible words only: no link address, URL, path or email (BL #2733)
  // CVL-544: the business's own names (gateContext's brand), for what is about the business.
  const who = whoOf(brand);
  // Draft-path A1 (2026-10-19): what the gate did and why, kept with the draft (suggestions.gate) for the owner's
  // review and the MCP door. Recording only: every verdict is the same as without it.
  const gate = { kept: 0, blanked: [], dropped: [] };
  const why = (t, h = false) => { const g = gateSentence(t, src, { keyword, heading: h, siteType, ...who }); return g.ok ? null : g.kind; };
  const line = (l, field = 'line') => {
    const kept = gateLine(l, src, { keyword, siteType, ...who });
    if (kept) gate.kept += 1;
    else if (String(l ?? '').trim()) gate.dropped.push({ field, text: String(l).trim(), kind: /\[Fill in:/i.test(String(l)) ? 'slot' : why(String(l), true), reason: GATE_REASON[/\[Fill in:/i.test(String(l)) ? 'slot' : why(String(l), true)] ?? GATE_REASON.claim });
    return kept;
  };
  const outcome = (field) => ({ sentence, kind, result, slot }) => {
    if (result === 'kept') gate.kept += 1;
    else if (result === 'blanked') gate.blanked.push({ field, original: sentence, slot, kind, reason: GATE_REASON[kind] ?? GATE_REASON.claim });
    else gate.dropped.push({ field, text: sentence, kind, reason: GATE_REASON[kind] ?? GATE_REASON.claim });
  };
  const opts = { keep, onReject, keyword, siteType, ...who };
  const out = {};
  // Never a page without a title: the writer's, else the page's own, else the search (gate.fallback says which).
  const safeTitle = gateLine(fallbackTitle, src, { keyword, siteType, ...who }) ?? (titleFromKeyword(keyword) || null);
  if (title !== undefined) {
    out.title = line(title, 'title');
    if (!out.title && safeTitle) { out.title = safeTitle; gate.fallback = { ...gate.fallback, title: safeTitle }; }
  }
  if (meta !== undefined) {
    const passes = (s) => gateSentence(s, src, { keyword, siteType, ...who }).ok || keep?.has(s.trim());
    out.meta = meta && !isMetaTalk(meta) && sentences(meta).every(passes) && !/\[Fill in:/i.test(meta) ? meta : null;
    if (meta && !out.meta) for (const s of sentences(meta)) if (!gateSentence(s, src, { keyword, siteType, ...who }).ok) onReject?.(s, 'meta');
    if (meta && out.meta) gate.kept += 1;
    else if (meta) gate.dropped.push({ field: 'meta', text: meta, kind: why(meta) ?? 'slot', reason: GATE_REASON[why(meta) ?? 'slot'] ?? GATE_REASON.claim });
  }
  if (outline !== undefined) {
    out.outline = (outline ?? []).map((l, i) => line(l, i === 0 ? 'h1' : 'outline') ?? (i === 0 ? (safeTitle ?? H1_SLOT) : null)).filter(Boolean);
    if ((outline ?? []).length && out.outline[0] === safeTitle && safeTitle && !gateLine(outline[0], src, { keyword, siteType, ...who })) gate.fallback = { ...gate.fallback, h1: safeTitle };
  }
  if (questions !== undefined) out.questions = (questions ?? []).map((q) => line(q, 'question')).filter(Boolean);
  out.body = body.map((s, i) => {
    const heading = String(s.heading ?? '');
    const g = heading ? gateSentence(heading, src, { heading: true, keyword, siteType, ...who }) : { ok: true };
    if (heading && g.ok) gate.kept += 1;
    const slot = slotFor(g.kind === 'promise' ? 'claim' : g.kind, siteType);
    if (heading && !g.ok) gate.blanked.push({ field: `body[${i}].heading`, original: heading, slot, kind: g.kind, reason: GATE_REASON[g.kind] ?? GATE_REASON.claim });
    return { heading: g.ok ? heading : slot, text: gateText(s.text, src, { ...opts, about: s.heading ?? '', onOutcome: outcome(`body[${i}]`) }) };
  }).filter((s) => s.text);
  out.faq = faq.map((p, i) => ({ q: line(p.q, `faq[${i}].q`), a: gateText(p.a, src, { ...opts, about: p.q ?? '', onOutcome: outcome(`faq[${i}].a`) }) })).filter((p) => p.q && p.a);
  out.fillIns = [...(out.outline ?? []).slice(0, 1), ...out.body.map((s) => `${s.heading} ${s.text}`), ...out.faq.map((p) => p.a)].reduce((n, t) => n + countFillIns(t), 0);
  // S3a: a meta description is never left empty. The model's, if it passes; else the page's own
  // (it is the site's words); else the first body sentence that passed whole and fits.
  if (meta !== undefined && !out.meta) {
    const own = String(fallbackMeta ?? '').trim();
    const firstClean = out.body.flatMap((s) => sentences(s.text)).find((x) => !/\[Fill in:/i.test(x) && x.length >= 30 && x.length <= 160);
    out.meta = own || firstClean || null;
  }
  out.gate = gate;
  return out;
}
