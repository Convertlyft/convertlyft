// CVL-750 S1 (owner, 2 Nov: "Approve, start S1"; Q96: "Prices need confirming"): the site's own published prices, read
// from the crawler's ?format=markdown of one of its pages, as Business facts (rebaseline/business-facts.md, the Model).
//
// EVERY service_price fact is stored usable=false (Q96): a crawled price is used only once the owner confirms or
// overrides it (S3). The extractor's rules decide three things only:
//   - whether a row makes a fact at all (no fact when it cannot be read for sure, names a person, or its figure or
//     currency would be a guess: the stored value is what the owner confirms, so it is never invented);
//   - the value, exactly as the page states it (a "$" or "DH" is kept as its sign, the currency left null);
//   - held_reason, the owner's warning: the first rule that applies, named in words, never quoting the page.
//
// Pure: no I/O (seo-common-words.mjs is a word list). Deterministic and fail-closed.
//
// [removed when published: a note that named a real site or a private business detail]
// " a | b |" (no separator row), each cell plain text or a whole-cell link "[text](url)" whose URL carries "(" and ")".
// Only a link's TEXT is read, with brackets and parentheses balanced; a URL is never read and never stored.
// Invisible characters (Unicode Cc/Cf/Co/Cn, newline and tab kept) are removed before anything is read, so no stored
// text carries one; a service or price cell holding a compatibility character (fullwidth, a superscript) makes no fact.
// S1 reads tables only.
//
// [removed when published: a note that named a real site or a private business detail]
// struck text reads "~~x~~", and a row holding any makes no fact. The crawler's `outOfScope` (the page's text the
// markdown leaves out: its chrome and the body outside the first main/article) is read for the page rules only, never
// stored, and its reasons rank LAST: a reason from the markdown itself always wins (SEO v2 Lead, 2 Nov).
import { isCommonWord } from './seo-common-words.mjs';

export const KINDS = ['service_price'];
/** The reason every crawled price carries when no rule says more (Q96, S1 AC). */
export const CONFIRM_REASON = 'a price is used only once the owner confirms it';
/** The owner's warnings, in the order they are given: the first that applies is the fact's held_reason. */
export const REASONS = {
  truncated: 'the page was cut at 40,000 characters, so its small print may be missing',
  twoValues: 'this service has more than one price on this page',
  amountUnclear: 'the price could not be read for sure, so no amount is kept',
  notEnglish: 'the page is not only in English, so its conditions could not be read',
  pageMark: 'a footnote mark on this page may change these prices',
  pageLine: 'a line elsewhere on this page speaks of prices or conditions',
  besideTable: 'a line beside this table may change these prices',
  tables: 'this section has more than one table',
  heading: 'the heading above this table may limit these prices',
  noHeader: 'the table has no header row',
  serviceHeader: 'the service column\'s header may limit these prices',
  groupRow: 'a row in this table that has no price may group or limit the others',
  columnHeader: 'this price column\'s header may limit this price',
  besidePrice: 'the cell beside this price may change it',
  serviceMore: 'the service\'s name holds a condition',
  currency: 'the page shows only a currency sign, not which currency',
};

// Currencies written so that only one is meant; signs and words several currencies share are kept as written.
const CODE = new Map([['aed', 'AED'], ['usd', 'USD'], ['us$', 'USD'], ['eur', 'EUR'], ['€', 'EUR'], ['gbp', 'GBP'], ['sar', 'SAR'],
  ['qar', 'QAR'], ['omr', 'OMR'], ['kwd', 'KWD'], ['bhd', 'BHD'], ['inr', 'INR'], ['₹', 'INR']]);
/** The currencies a fact can be in: the codes the extractor reads (S3's Edit and Add accept these only). */
export const CURRENCIES = [...new Set(CODE.values())];
const SIGN = new Set(['$', '£', 'dh', 'dhs', 'dirham', 'dirhams', 'dollar', 'dollars', 'pound', 'pounds', 'riyal', 'riyals', 'rupee', 'rupees']);
/** A currency as written: { currency, symbol } (symbol only when several currencies share it), or null. */
const currencyOf = (raw) => { const t = String(raw ?? '').toLowerCase(); return CODE.has(t) ? { currency: CODE.get(t), symbol: null } : SIGN.has(t) ? { currency: null, symbol: raw } : null; };
// A figure as the page means it, unambiguously: "1,200" or "1200", two decimals at most ("1.500" may be 1500 or 1.5).
const NUMBER = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/;
const amountOf = (raw) => (NUMBER.test(raw) ? Number(raw.replace(/,/g, '')) : null);
const MARK = /[*†‡¹²³⁴⁵⁶⁷⁸⁹⁰^]/u;
const FOOTNOTE = /^\s*(?:[*†‡¹²³⁴⁵⁶⁷⁸⁹]|note\b)/iu;
const QUOTED_ONLY = /^(?:quoted(?:\s+per\s+\p{L}+)?|(?:price\s+)?on\s+request)\.?$/iu;
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}]/gu;
// Allow-lists, never deny-lists, for what may stand beside a price unremarked; anything else is a warning.
const HEADING_WORDS = new Set(['our', 'the', 'and', 'of', 'list', 'fee', 'fees', 'price', 'prices', 'pricing', 'rate', 'rates',
  'charge', 'charges', 'cost', 'costs', 'tariff', 'tariffs', 'service', 'services']);
const SERVICE_HEADER_WORDS = new Set([...HEADING_WORDS, 'document', 'documents', 'item', 'items', 'type', 'description', 'name']);
const PRICE_HEADER_WORDS = new Set(['our', 'the', 'fee', 'fees', 'price', 'prices', 'cost', 'costs', 'rate', 'rates', 'charge',
  'charges', 'amount', 'aed', 'usd', 'eur', 'gbp', 'sar', 'qar', 'omr', 'kwd', 'bhd', 'inr']);
const COLUMN_WORDS = new Set(['standard', 'normal', 'regular', 'urgent', 'express', 'same', 'next', 'day', 'individual',
  'individuals', 'company', 'companies', 'per', 'page', 'document']);
const BUTTON_WORDS = new Set(['get', 'a', 'an', 'request', 'whatsapp', 'quote', 'book', 'now', 'order', 'enquire', 'enquiry',
  'contact', 'us', 'call', 'ask', 'chat', 'message', 'online', 'here']);
// A word in the service's own name that is a condition (B9): a warning; the fact stays held, as every price is.
const SERVICE_CONDITION = /\b(?:approx\w*|estimate\w*|only|members?|weekdays?|weekends?|from|until|minimum|starting|discount\w*|offer\w*|extra|additional|plus|excl\w*|incl\w*)\b|[()]/i;
// A line about prices or conditions, anywhere on the page (B6: fail closed, wide on purpose).
// Read on its NFKC form (fullwidth lookalikes fold); a few other languages' price words too (L4).
const PRICE_TALK = /\b(?:price|fee|cost|charge|rate|tariff|discount|offer|saving|add|extra|vary|varies|depend|change|indicative|estimate|approx|only|until|minimum|deposit|subject|exclud|includ|plus|vat|tax|surcharge|government|prix|tva|frais|tarif|precio|iva|preis|mwst|kosten|gebühr)\w*|\d|[$€£₹%]/iu;
const talks = (s) => PRICE_TALK.test(s.normalize('NFKC'));
// A person: a title before a name, an e-mail address (or one written "[at]"), a phone-like run of digits, letters outside
// the Latin script (a name in them cannot be told from a service), or two capitalised words in a row that are neither
// everyday words nor acronyms ("Sarah Ahmed"). Their row makes no fact; their section, if its heading names one, none.
const TITLE = /\b(?:Dr|Mr|Mrs|Ms|Miss|Mx|Prof|Sir|Dame|Eng|Adv|Doctor|Sheikh|Sheikha|H\.?E)\.?\s*\p{Lu}/u;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+|[\w.+-]+\s*[[(]\s*at\s*[\])]\s*[\w-]+/i;
const PEOPLE_SECTION = /\b(?:team|staff|people|meet|lawyers|notaries|partners|founders?|about us|who we are|experts?|consultants?|advisors?|advisers?)\b/i;
const NON_LATIN = /(?![\p{Script=Latin}])\p{L}/u;
const phoneLike = (s) => (s.match(/\+?\d[\d\s().-]{5,}\d/g) ?? []).some((m) => (m.match(/\d/g) ?? []).length >= 7);
function nameLike(s) {
  // [removed when published: a note that named a real site or a private business detail]
  // fact, accepted); an initial before a name ("A. Khan"), or initials after with/by ("with S.A."), count too.
  // [removed when published: a note that named a real site or a private business detail]
  const titled = s.toLowerCase().replace(/\p{L}+/gu, (x) => x[0].toUpperCase() + x.slice(1));
  if (s !== s.toLowerCase() && s === s.toUpperCase() && titled !== s && nameLike(titled)) return true;
  if ([...s.matchAll(/\b\p{Lu}\.\s?(\p{Lu}\p{Ll}+)/gu)].some((m) => !isCommonWord(m[1].toLowerCase()))) return true;
  if (/\b(?:[Ww]ith|[Bb]y)\s+\p{Lu}\./u.test(s)) return true; // initials only, after with/by ("with S.A.", "by K.")
  const w = s.match(/\p{L}+/gu) ?? [];
  const cap = (x) => /^\p{Lu}\p{Ll}/u.test(x);
  return w.some((a, i) => i + 1 < w.length && cap(a) && cap(w[i + 1]) && !isCommonWord(a.toLowerCase()) && !isCommonWord(w[i + 1].toLowerCase()));
}
const personal = (s) => TITLE.test(s) || EMAIL.test(s) || /(?:^|\s)@\w/.test(s) || phoneLike(s) || NON_LATIN.test(s) || nameLike(s);

/** A markdown link at s[i]: { text, end } with [ ] and ( ) balanced; null when none; false when one never closes. */
function linkAt(s, i) {
  if (s[i] !== '[') return null;
  let d = 0;
  let j = i;
  for (; j < s.length; j++) if (s[j] === '[') d++; else if (s[j] === ']' && --d === 0) break;
  if (j >= s.length || s[j + 1] !== '(') return null;
  d = 0;
  for (let k = j + 1; k < s.length; k++) if (s[k] === '(') d++; else if (s[k] === ')' && --d === 0) return { text: unlink(s.slice(i + 1, j)), end: k + 1 };
  return false;
}
/** Text with each link's text in its place; null when a link never closes. */
function unlink(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const l = linkAt(s, i);
    if (l === false || (l && l.text === null)) return null;
    if (l) { out += l.text; i = l.end - 1; } else out += s[i];
  }
  return out;
}
// Paired emphasis only: a lone "*" stays, so a footnote mark is still seen.
// CVL-829: "*Free*" glued to a letter before it ("5k*Free*10k", the crawler's slider labels) is emphasis too, when it
// [removed when published: a note that named a real site or a private business detail]
const emph = (s) => s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1').replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, '$1$2')
  .replace(/(\p{L})\*(\p{L}(?:[^*\n]*\p{L})?)\*(?!\*)/gu, '$1$2').replace(/`([^`]*)`/g, '$1');
const plain = (s) => { const u = unlink(String(s ?? '')); return u === null ? null : emph(u).replace(/\s+/g, ' ').trim(); };
const wordsOf = (s) => (String(s).toLowerCase().match(/[\p{L}]+/gu) ?? []);
// Plain words from `allowed`, at least one, and nothing but letters and spaces (B7, L6).
const only = (s, allowed) => /^[\p{L}\s]+$/u.test(s) && wordsOf(s).length > 0 && wordsOf(s).every((w) => allowed.has(w));

/** A table row's cells, split at "|" outside links (an escaped "\|" is no split); null when a link never closes. */
function cellsOf(line) {
  const cells = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    const l = linkAt(line, i);
    if (l === false) return null;
    if (l) { cur += line.slice(i, l.end); i = l.end - 1; } else if (line[i] === '\\' && line[i + 1] === '|') { cur += '\\|'; i++; } else if (line[i] === '|') { cells.push(cur); cur = ''; } else cur += line[i];
  }
  cells.push(cur);
  if (!cells[0].trim()) cells.shift(); // a GitHub-style leading pipe
  if (!cells.at(-1)?.trim()) cells.pop(); // the trailing pipe
  return cells;
}
/** A cell: empty, wholly one link (its text), plain text, or bad (text mixed with a link, a broken link, an escape, a URL
 *  leftover). A bad cell makes its row no fact. */
function cellOf(raw) {
  const c = raw.trim();
  if (!c) return { kind: 'empty', text: '' };
  const l = linkAt(c, 0);
  let kind = 'text';
  let text;
  if (l === false || (l && l.text === null)) return { kind: 'bad', text: '' };
  if (l && l.end === c.length) { kind = 'link'; text = emph(l.text).replace(/\s+/g, ' ').trim(); } else if (c.includes('](')) return { kind: 'bad', text: '' };
  else text = plain(c);
  if (text === null || /\]\(|%[0-9a-f]{2}|\\|https?:|~~/i.test(text)) return { kind: 'bad', text: '' }; // ~~ struck (S1b)
  return { kind, text };
}

// Tokens: "US$" whole, numbers with their separators, words, signs.
const tokensOf = (s) => [...s.matchAll(/US\$|\d[\d.,]*\d|\d|[\p{L}]+|[$€£₹]/gu)].map((m) => ({ raw: m[0], at: m.index, end: m.index + m[0].length }));
/** Every price in `s`: a number with a currency right beside it. */
function pricesOf(s) {
  const k = tokensOf(s);
  const out = [];
  k.forEach((x, i) => {
    if (!/^\d/.test(x.raw)) return;
    const before = currencyOf(k[i - 1]?.raw);
    const cur = before ?? currencyOf(k[i + 1]?.raw);
    if (cur) out.push({ figure: x.raw, ...cur, at: before ? k[i - 1].at : x.at });
  });
  return out;
}
const CUR = String.raw`US\$|[$€£₹]|\p{L}{2,8}`;
const NUM = String.raw`\d[\d.,]*\d|\d`;
const EXACT = new RegExp(String.raw`^(?:(from|starting (?:at|from)|starts? (?:at|from))\s+)?(?:(${CUR})\s?(${NUM})|(${NUM})\s?(${CUR}))(?:\s?(?:–|-|to)\s?(?:(${CUR})\s?)?(${NUM})(?:\s?(${CUR}))?)?(?:\s+(per\s+\p{L}+))?\.?$`, 'iu');

/**
 * A price cell, read so the stored value is exactly what the page states: { value, exact }, { bad: true } (no fact: a
 * figure that could be read two ways, a zero, two prices, a mismatched range) or null (no price in it).
 */
function priceCell(text) {
  if (QUOTED_ONLY.test(text)) return { value: { amount: null, currency: null, basis: 'quoted', conditions: [] }, exact: true };
  const parse = text.replace(/\buae\s+dirhams?\b/gi, 'AED'); // the one way "dirham" names one currency
  const p = pricesOf(parse);
  if (!p.length) return null;
  if (tokensOf(parse).some((x) => /^\d/.test(x.raw) && !amountOf(x.raw))) return { bad: true }; // "1.500", "6,20", "0"
  const m = EXACT.exec(parse);
  const c1 = m && currencyOf(m[2] ?? m[5]);
  if (m && c1) {
    const value = { amount: amountOf(m[3] ?? m[4]), currency: c1.currency, basis: m[1] ? 'from' : 'exact', conditions: [] };
    if (c1.symbol) value.symbol = c1.symbol;
    const others = [m[6], m[8]].filter(Boolean).map(currencyOf);
    if (others.some((c) => !c || c.currency !== c1.currency || c.symbol !== c1.symbol)) return { bad: true }; // [removed when published: a note that named a real site or a private business detail]
    if (m[7]) {
      if (m[1]) return held(p[0], text, p.length); // [removed when published: a note that named a real site or a private business detail]
      value.basis = 'range';
      value.max = amountOf(m[7]);
      if (!(value.max > value.amount)) return { bad: true };
    }
    if (m[9]) value.unit = m[9].toLowerCase().replace(/\s+/g, ' ');
    return { value, exact: true };
  }
  return held(p[0], text, p.length);
}
/**
 * One price in a cell the exact grammar did not read: the cell kept verbatim as its condition, and NO amount (Orch and
 * [removed when published: a note that named a real site or a private business detail]
 * more, and the amount is what the owner confirms. The fact stays, held, with its fixed reason. Two prices: no fact.
 */
function held(p, text, n) {
  if (n !== 1) return { bad: true };
  const value = { amount: null, currency: p.currency, basis: null, conditions: [text] }; // no amount: no basis ("up to" is not exact)
  if (p.symbol) value.symbol = p.symbol;
  return { value, exact: false, unclear: true };
}

const kindOf = (line) => (!line.trim() ? 'blank' : /^\s*#/.test(line) ? 'heading' : FOOTNOTE.test(line) ? 'footnote'
  : /\|\s*$/.test(line) && (cellsOf(line)?.length ?? 0) >= 2 ? 'row' : 'text');
const heading = (line) => line.replace(/^\s*#+\s*/, '').trim();

/**
 * The service_price facts in one page's markdown. Each: { kind, subject, value, quote, usable: false, held_reason }.
 * `quote` is the row as read (its cells' text, never a URL); `held_reason` names the first rule that applies.
 * opts: { truncated } (the crawler cut the markdown), { lang } (the page's html lang), and { outOfScope,
 * outOfScopeTruncated } (the text the markdown leaves out, and whether the crawler cut it).
 * @param {string} markdown
 * @param {{ truncated?: boolean, lang?: string | null, outOfScope?: string, outOfScopeTruncated?: boolean }} [opts]
 */
export function extractFacts(markdown, { truncated = false, lang = null, outOfScope = '', outOfScopeTruncated = false } = {}) {
  const visible = (s) => String(s ?? '').replace(INVISIBLE, (c) => (c === '\n' || c === '\t' ? c : ''));
  const lines = visible(markdown).split('\n');
  // The page rules over the text the markdown leaves out (S1b): used only when no reason from the markdown applies.
  const out = visible(outOfScope);
  const outside = [outOfScopeTruncated === true && 'truncated', NON_LATIN.test(out) && 'notEnglish', MARK.test(out) && 'pageMark', talks(out) && 'pageLine'].filter(Boolean);
  const kinds = lines.map(kindOf);
  const text = (l, i) => (kinds[i] === 'heading' ? heading(l) : plain(l) ?? l);
  const page = {
    truncated: truncated === true,
    notEnglish: (typeof lang === 'string' && lang.trim() !== '' && (lang.length > 35 || !/^en\b/i.test(lang.trim()))) || lines.some((l, i) => NON_LATIN.test(text(l, i))),
    mark: lines.some((l, i) => MARK.test(text(l, i))),
  };
  const sections = [];
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && !(kinds[i] === 'heading' && i > start)) continue;
    const level = kinds[start] === 'heading' ? lines[start].match(/^\s*(#+)/)[1].length : 0;
    sections.push({ lines: lines.slice(start, i), kinds: kinds.slice(start, i), level });
    start = i;
  }
  // Prose, a footnote or a non-price heading in ANOTHER section that speaks of prices or conditions (B6).
  const talk = sections.map((s) => s.lines.some((l, i) => (s.kinds[i] === 'text' || s.kinds[i] === 'footnote' || (s.kinds[i] === 'heading' && !only(heading(l), HEADING_WORDS)))
    && talks(s.kinds[i] === 'heading' ? heading(l) : plain(l) ?? l)));
  // A table row with no price that speaks of prices or conditions (" Payment | All prices exclude VAT |"), anywhere on
  // the page: every table on the page is warned (Orch's bypass agent, #2080 r3). A table's first row is skipped only
  // when the table has priced rows after it (it is their header); a one-row caution table counts.
  const priced = (l) => (cellsOf(l) ?? []).some((c) => pricesOf(cellOf(c).text).length);
  const cautionRow = sections.some((s) => {
    const runs = [];
    s.kinds.forEach((k, i) => { if (k === 'row') { if (!runs.length || s.kinds.slice(runs.at(-1).at(-1) + 1, i).some((x) => x !== 'blank')) runs.push([]); runs.at(-1).push(i); } });
    return runs.some((run) => run.some((i, n) => !(n === 0 && run.slice(1).some((j) => priced(s.lines[j]))) && !priced(s.lines[i]) && talks(plain(s.lines[i]) ?? s.lines[i])));
  });
  // A section's ancestors: each nearer heading of a higher level above it ("## Corporate clients" over "### Rates").
  const ancestors = (n) => {
    const out = [];
    let level = sections[n].level;
    for (let m = n - 1; m >= 0 && level > 1; m--) if (sections[m].level && sections[m].level < level) { out.push(sections[m]); level = sections[m].level; }
    return out;
  };
  const facts = sections.flatMap((s, n) => {
    const up = ancestors(n);
    return sectionFacts(s.lines, s.kinds, { ...page, line: cautionRow || talk.some((t, m) => t && m !== n && !up.includes(sections[m])),
      upHeading: up.some((a) => !only(heading(a.lines[0]), HEADING_WORDS)), upText: up.some((a) => a.kinds.some((k) => k === 'text' || k === 'footnote')) });
  });
  // One service with more than one value on the page: every one of them says so (B4).
  const values = new Map();
  for (const f of facts) values.set(f.subject.toLowerCase(), new Set([...(values.get(f.subject.toLowerCase()) ?? []), JSON.stringify(f.value)]));
  return facts.map(({ reasons, ...f }) => {
    const all = values.get(f.subject.toLowerCase()).size > 1 ? ['twoValues', ...reasons] : reasons;
    const first = Object.keys(REASONS).find((r) => all.includes(r)) ?? Object.keys(REASONS).find((r) => outside.includes(r));
    return { ...f, usable: false, held_reason: first ? REASONS[first] : CONFIRM_REASON };
  });
}

function sectionFacts(lines, kinds, page) {
  const head = kinds[0] === 'heading' ? heading(lines[0]) : null;
  if (!kinds.includes('row')) return [];
  if (head && (PEOPLE_SECTION.test(head) || TITLE.test(head) || EMAIL.test(head) || phoneLike(head))) return []; // a people section
  const others = lines.filter((_, i) => kinds[i] === 'text' || kinds[i] === 'footnote').map((l) => plain(l) ?? l.trim());
  if (others.some((l) => TITLE.test(l) || EMAIL.test(l) || phoneLike(l))) return []; // a person named beside the table
  const tables = [];
  for (let i = 0; i < lines.length; i++) {
    if (kinds[i] !== 'row') continue;
    const rows = [];
    let j = i;
    while (j < lines.length && (kinds[j] === 'row' || kinds[j] === 'blank')) { if (kinds[j] === 'row') rows.push(lines[j]); j++; }
    tables.push(rows);
    i = j - 1;
  }
  const shared = [page.truncated && 'truncated', page.notEnglish && 'notEnglish', page.mark && 'pageMark', page.line && 'pageLine',
    (others.length || page.upText) && 'besideTable', tables.length > 1 && 'tables', ((head && !only(head, HEADING_WORDS)) || page.upHeading) && 'heading'].filter(Boolean);
  return tables.flatMap((rows) => tableFacts(rows, shared));
}

const LIMIT = { subject: 300, quote: 2000 };
// The plan rule (owner, 4 Nov grill: "Yes, add a plan rule"; GLOSSARY BUSINESS_FACTS): a price column headed by one
// [removed when published: a note that named a real site or a private business detail]
const PERIOD = new Map([['monthly', 'per month'], ['yearly', 'per year'], ['annual', 'per year'], ['annually', 'per year']]);
const STEP = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?[kKmM]?\+?$/;
const YEAR = /^(?:19|20)\d\d$/; // "2026" is a year, not a step (#2220 review M1)
// A header that names a service or a code, not a usage ("Service", "Code"): its table is a fee table (#2220 review M1).
const NOT_USAGE = new Set([...SERVICE_HEADER_WORDS, 'code', 'codes']);
const qualifies = (s) => SERVICE_CONDITION.test(s) || /\b(?:per|each)\b/i.test(s); // "per page" beside a plan price
const stepUnit = (h) => (/^\p{Lu}\p{Ll}/u.test(h) ? h[0].toLowerCase() + h.slice(1) : h); // "Visits a month", not "SEO"

/**
 * The plan rule's facts from one table: per step row, one per clean price under a period column ("$15": an exact price
 * and nothing else; "Free", "Talk to us", "from $89", "$890 + VAT" make none). The page's and section's reasons, a
 * priceless row that is not a step (it may group the steps after it), a qualifier in another cell of the row ("per
 * page", "(members)") and the currency sign warn; the other cells are otherwise the step's allowances, named by their
 * own headers.
 */
function planFacts(rows, header, shared) {
  const periods = header.flatMap((h, k) => (k > 0 && PERIOD.has(h.toLowerCase()) ? [k] : []));
  if (!periods.length || !/^[\p{L}\s]+$/u.test(header[0]) || only(header[0], NOT_USAGE)) return [];
  const group = rows.slice(1).some((cells) => cells && cells.every((c) => c.kind !== 'bad') && cells.some((c) => c.text)
    && !STEP.test(cells[0].text) && !cells.slice(1).some((c) => pricesOf(c.text).length || QUOTED_ONLY.test(c.text)));
  const facts = [];
  for (const cells of rows.slice(1)) {
    if (!cells || cells.length < 2 || cells.some((c) => c.kind === 'bad') || !STEP.test(cells[0].text) || YEAR.test(cells[0].text)) continue;
    if (cells.some((c) => !isButton(c) && personal(c.text))) continue;
    const quote = cells.map((c) => c.text).join(' | ');
    if (quote.length > LIMIT.quote) continue;
    const beside = cells.some((c, k) => k > 0 && !periods.includes(k) && c.kind !== 'empty' && !isButton(c) && qualifies(c.text));
    for (const k of periods) {
      const t = cells[k]?.text ?? '';
      const read = t === t.normalize('NFKC') ? priceCell(t) : null;
      if (!read || read.bad || !read.exact || read.value.basis !== 'exact' || read.value.unit || !(read.value.amount > 0)) continue;
      const subject = `${cells[0].text} ${stepUnit(header[0])} (${header[k]})`;
      if (subject.length > LIMIT.subject) continue;
      facts.push({ kind: 'service_price', subject, value: { ...read.value, unit: PERIOD.get(header[k].toLowerCase()) }, quote,
        reasons: [...shared, group && 'groupRow', beside && 'besidePrice', read.value.symbol && 'currency'].filter(Boolean) });
    }
  }
  return facts;
}
const isButton = (c) => c.kind === 'link' && only(c.text, BUTTON_WORDS);

function tableFacts(rowLines, shared) {
  const rows = rowLines.map((l) => cellsOf(l)).map((cells) => (cells ? cells.map(cellOf) : null));
  const first = rows[0];
  const isHeader = first && first.every((c) => c.kind !== 'bad') && !first.some((c) => pricesOf(c.text).length || /\d/.test(c.text) || MARK.test(c.text))
    && first.slice(1).every((c) => !QUOTED_ONLY.test(c.text));
  const header = isHeader ? first.map((c) => c.text) : null;
  if (header && header.some((h) => h && personal(h))) return []; // a person named in the header row: nothing from the table
  const table = [...shared, !header && 'noHeader', header && header[0] && !only(header[0], SERVICE_HEADER_WORDS) && 'serviceHeader'];
  // A row with words and no price groups or limits the rows around it ("Individuals", "All fees exclude VAT", B4, B5).
  if (rows.some((cells, r) => !(isHeader && r === 0) && cells && cells.every((c) => c.kind !== 'bad') && cells.some((c) => c.text)
    && !cells.slice(1).some((c) => pricesOf(c.text).length || QUOTED_ONLY.test(c.text)))) table.push('groupRow');
  // Every price column's header, for the whole table: one column a price word, several the plain words that name a
  // column ("Standard", "Urgent"); a condition in any of them ("Approx urgent", "Members only", "Was") warns every row.
  const cols = new Set(rows.flatMap((cells, r) => (!cells || (isHeader && r === 0) ? [] : cells.slice(1).flatMap((c, k) => (pricesOf(c.text).length || QUOTED_ONLY.test(c.text) ? [k + 1] : [])))));
  if (header && [...cols].some((k) => !only(header[k] ?? '', cols.size > 1 ? COLUMN_WORDS : PRICE_HEADER_WORDS))) table.push('columnHeader');
  const facts = [];
  for (const [r, cells] of rows.entries()) {
    if (isHeader && r === 0) continue;
    if (!cells || cells.length < 2 || cells.some((c) => c.kind === 'bad')) continue; // unreadable for sure: no fact
    const service = cells[0].text;
    if (!service || /\d/.test(service) || service !== service.normalize('NFKC')) continue;
    // A person's name, e-mail or phone anywhere in the row, or letters outside the Latin script: nothing is stored.
    if (cells.some((c) => !isButton(c) && personal(c.text))) continue;
    const read = cells.slice(1).map((c, k) => ({ c, col: k + 1, read: c.text === c.text.normalize('NFKC') ? priceCell(c.text) : (pricesOf(c.text).length ? { bad: true } : null) })).filter((x) => x.read);
    if (!read.length || read.some((x) => x.read.bad)) continue; // no price, or one that would be a guess: no fact
    if (new Set(read.map((x) => `${x.read.value.currency}|${x.read.value.symbol ?? ''}`).filter((k) => k !== 'null|')).size > 1) continue; // [removed when published: a note that named a real site or a private business detail]
    const quote = cells.map((c) => c.text).join(' | ');
    if (service.length > LIMIT.subject || quote.length > LIMIT.quote) continue; // never stored cut short
    const extra = cells.slice(1).filter((c, k) => !read.some((x) => x.col === k + 1) && c.kind !== 'empty' && !isButton(c));
    const multi = read.length > 1;
    for (const x of read) {
      const colHead = header?.[x.col] ?? '';
      // A column's header names the subject only when it is plain column words; any other header ("Sarah", "Was")
      // would be stored in the subject, so that column makes no fact (#2080 r2, 2a).
      if (multi && !only(colHead, COLUMN_WORDS)) continue;
      const subject = multi ? `${service} (${colHead})` : service;
      if (subject.length > LIMIT.subject) continue;
      const reasons = [...table, extra.length && 'besidePrice', x.read.unclear && 'amountUnclear', SERVICE_CONDITION.test(service) && 'serviceMore', x.read.value.symbol && 'currency'].filter(Boolean);
      facts.push({ kind: 'service_price', subject, value: x.read.value, quote, reasons });
    }
  }
  return header ? [...facts, ...planFacts(rows, header, shared)] : facts; // step rows have a digit: never read above
}
