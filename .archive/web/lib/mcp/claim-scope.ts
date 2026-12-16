/**
 * CVL-525 — which figures a sentence can be about, before any numeral is matched. False passes measured on
 * [removed when published: a note that named a real site or a private business detail]
 * back:
 *  - a row's number for the total: "Visits were 120." on the paid channel's row beside a total of 600. A row's
 *    figure backs a sentence that names that row; a sentence naming a page rules out every other page's row; with
 *    nothing named, a row backs it only when no receipt holds that figure (visits and sessions alike) as its total,
 *    at its top or as a breakdown's `totals` — another receipt's total not when the sentence says the row's own
 * [removed when published: a note that named a real site or a private business detail]
 *    "the home page" for "/"), its date, its hour ("15:00"), or a word only that row of the list has and that is no
 *    figure's word ("paid search"; "Google", shared by two rows, names neither; "visit" is a figure's word);
 * [removed when published: a note that named a real site or a private business detail]
 *    (`query.filters`, or the query itself). A receipt filtered by where its visits came from backs only a sentence
 *    that says which, and not as "excluding paid". A device or country is no such filter here: a funnel on computers is
 *    still that funnel (CVL-609: `scopeNamed` asks for it to be said, after master's rules certify);
 *  - another window's number: a sentence that states its dates or window is backed only by receipts counted over
 *    it, and "the last 7 days" by the latest of those.
 */
import type { ClaimReceipt } from './check-claim';
import { dateInWindows, periodMatches, phraseMatches, snapshotDays, windowsOf, type liftTimeSpans } from './claim-windows';

interface Scoped { name: string; value?: number; receipt?: number; row?: string[]; list?: string; top?: true; model?: string }
/** A visit is a session: a row's `visits` has cvl_kpi's `sessions` for its total. */
const TOTAL_NAME: Record<string, string> = { visits: 'sessions', visit: 'sessions', session: 'sessions' };
/** A total's name without its place (`totals_rate`, `rows_rate` are both `rate`), a visit a session. */
const totalName = (name: string) => {
  const core = name.toLowerCase().split(/[^a-z0-9]+/).filter((p) => p && p !== 'totals' && p !== 'total' && p !== 'rows').join('_');
  return TOTAL_NAME[core] ?? core;
};
const NEGATED = /\b(?:excluding|except(?: for)?|without|not|other than|besides|outside(?: of)?|apart from|aside from)\s+(?:(?:from|in|on|via|through)\s+)?(?:the\s+)?$/i;
type Time = Pick<ReturnType<typeof liftTimeSpans>, 'dates' | 'windows' | 'periods'>;

export const FILTERS = ['source', 'campaign', 'channel', 'medium', 'referrer', 'utm_source', 'utm_campaign', 'utm_medium'];
const norm = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** The sentence says this value as words of its own (`autumn_sale` as "autumn sale"), and not negated. A long
 *  sentence is normalised once, not once per row word. */
let lastSentence = '';
let lastNorm = '  ';
export function says(sentence: string, value: string): boolean {
  const base = norm(value);
  if (base.trim() === '') return false;
  if (sentence !== lastSentence) [lastSentence, lastNorm] = [sentence, norm(sentence)];
  const s = lastNorm;
  // Singular or plural ("phones" names `phone`).
  const forms = [base, base.endsWith('s ') ? `${base.slice(0, -2)} ` : `${base.slice(0, -1)}s `];
  for (const v of forms) for (let at = s.indexOf(v); at >= 0; at = s.indexOf(v, at + 1)) if (!NEGATED.test(s.slice(0, at + 1))) return true;
  return false;
}

/** CVL-959: two rows with the very same words, in order. */
const twins = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((w, i) => norm(w) === norm(b[i]!));

const pathOf = (v: string): string | null => {
  if (v.startsWith('/')) return v;
  try { return /^https?:/.test(v) ? new URL(v).pathname : null; } catch { return null; }
};
/**
 * [removed when published: a note that named a real site or a private business detail]
 * and a funnel its filter: `phone`, `desktop`, `tablet`, or an ISO country code.
 */
const DEVICE_CODES = new Set(['phone', 'desktop', 'tablet']);
const DEVICES: Record<string, string> = { phone: 'phone', phones: 'phone', mobile: 'phone', mobiles: 'phone', desktop: 'desktop', desktops: 'desktop', computer: 'desktop', computers: 'desktop', tablet: 'tablet', tablets: 'tablet',
  // CVL-609 (review of #1843): the other words for them.
  smartphone: 'phone', smartphones: 'phone', cellphone: 'phone', cellphones: 'phone', handset: 'phone', handsets: 'phone', pc: 'desktop', pcs: 'desktop', laptop: 'desktop', laptops: 'desktop' };
const COUNTRY_ALIASES: Record<string, string> = { uae: 'AE', emirates: 'AE', usa: 'US', america: 'US', uk: 'GB', britain: 'GB', ksa: 'SA', saudi: 'SA', turkey: 'TR', turkiye: 'TR', 'czech republic': 'CZ' };
const COUNTRIES = (() => {
  const names = new Map<string, string>(Object.entries(COUNTRY_ALIASES));
  const regions = new Intl.DisplayNames(['en'], { type: 'region' });
  for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    const name = regions.of(code);
    if (name && name !== code && !/unknown/i.test(name)) names.set(name.toLowerCase(), code);
  }
  return names;
})();
const contextOf = (value: string): string | null => {
  const v = value.trim();
  return DEVICES[v.toLowerCase()] ?? (/^[A-Z]{2}$/.test(v) ? v : COUNTRIES.get(v.toLowerCase()) ?? null);
};
/** CVL-547: a breakdown row's device ("phone", "desktop"), or null. */
export const deviceCode = (value: string): string | null => DEVICES[value.trim().toLowerCase()] ?? null;

const DEVICE_WORD = /\b((?:smart|cell)?phones?|mobiles?|handsets?|desktops?|computers?|laptops?|pcs?|tablets?)\b/g;
const EXCLUDED_BEFORE = /(?:\b(?:excluding|except(?: for)?|without(?: counting)?|other than|apart from|aside from|instead of|rather than|not|no|nor|neither)|\bnon-?)\s*(?:(?:on|the|from)\s+)?$/;
const EXCLUDED_AFTER = /^\s+(?:excluded|aside|set aside|left out)\b/;
/**
 * CVL-547 (the device family of #1696's shared false passes): the devices a clause says its numbers are NOT on — after
 * "excluding", "except", "without", "other than", "apart from", "instead of", "rather than", "not", "neither"/"nor" or
 * "non-", or before "excluded", "aside", "left out" — and a list on from one ("excluding phones and desktops").
 */
export function devicesExcluded(clause: string): Set<string> {
  const text = clause.toLowerCase();
  const out = new Set<string>();
  let previous: { end: number; out: boolean } | null = null;
  for (const m of text.matchAll(DEVICE_WORD)) {
    const code = DEVICES[m[1]!]!;
    const listed: boolean = previous !== null && previous.out && /^\s+(?:and|or|nor|&)\s+$/.test(text.slice(previous.end, m.index));
    const excluded: boolean = listed || EXCLUDED_BEFORE.test(text.slice(Math.max(0, m.index - 30), m.index)) || EXCLUDED_AFTER.test(text.slice(m.index + m[0].length));
    if (excluded) out.add(code);
    previous = { end: m.index + m[0].length, out: excluded };
  }
  return out;
}

/** CVL-547: the country rows the sentence names, worked out once per check (review of #1895: once per row word was 100x
 *  slower): a code as written ("US"; "us" is a word), or one of its names ("the United States", "the USA"). A code it sets
 *  aside ("except AE", "other than the US") names no row. */
export function countriesSaid(sentence: string): Set<string> {
  const out = new Set<string>();
  for (const m of sentence.matchAll(/\b[A-Z]{2}\b/g)) {
    if (!/\b(?:except(?:\s+for)?|other\s+than|besides|apart\s+from)\s+(?:the\s+)?$/i.test(sentence.slice(Math.max(0, m.index - 24), m.index))) out.add(m[0]);
  }
  for (const [name, code] of COUNTRIES) if (!out.has(code) && says(sentence, name)) out.add(code);
  return out;
}
/**
 * CVL-609 (owner decision (b), Orch ruling 2026-10-31) — a figure always carries its scope. A receipt filtered to a
 * device or a country (`query.device`, `query.country`, or the same in `query.filters`) backs only a sentence that says
 * which: "on phones" or "mobile" for phones, "computers" or "desktop" for computers, "from Turkey" or "Türkiye" for TR —
 * and not said as "not on phones". The other filters (where visits came from) are `scopeFigures`' own, below.
 */
export function scopeNamed(sentence: string, r: ClaimReceipt): boolean {
  const q = r.query ?? {}, f = (q.filters ?? {}) as Record<string, unknown>;
  const wanted = [q.device, q.country, f.device, f.country].filter((v): v is string => typeof v === 'string' && v !== '');
  if (wanted.length === 0) return true;
  const said = contextsSaid(sentence);
  return wanted.every((v) => {
    const c = contextOf(v);
    if (c === null) return false;
    if (said.has(c)) return true;
    // A country said anywhere by one of its names ("Turkey's visits", "Czechia"), not only after "from"/"in".
    return !DEVICE_CODES.has(c) && [...COUNTRIES].some(([name, code]) => code === c && says(sentence, name));
  });
}

/** The devices and countries a sentence (or clause) says its numbers are on. */
function contextsSaid(text: string): Set<string> {
  const out = new Set<string>();
  // A device said as not ("not on phones", "excluding phones") is kept as "!phone": no figure is about "not phones".
  for (const m of text.toLowerCase().matchAll(/\b((?:smart|cell)?phones?|mobiles?|handsets?|desktops?|computers?|laptops?|pcs?|tablets?)\b/g)) {
    const not = /\b(?:not|no|nor|excluding|except|other than|apart from)\s+(?:on\s+|the\s+|from\s+)?$/.test(text.toLowerCase().slice(Math.max(0, m.index - 20), m.index));
    out.add((not ? '!' : '') + DEVICES[m[1]!]!);
  }
  for (const m of text.matchAll(/\b(?:from|in)\s+(?:the\s+)?([A-Z][\p{L}.]*(?:\s+[A-Z][\p{L}]*){0,3})/gu)) {
    const words = m[1]!.split(/\s+/);
    for (let n = words.length; n > 0; n--) {
      const code = COUNTRIES.get(words.slice(0, n).join(' ').toLowerCase().replace(/\.$/, ''));
      if (code) { out.add(code); break; }
    }
  }
  return out;
}

/** The paths a sentence writes out, "/a/b" whole; "the home page" is "/". CVL-959: a page written as its whole address
 *  ("https://convertlyft.example/pricing", "convertlyft.example/pricing") is kept as its host and path, `@convertlyft.example/pricing`,
 *  so it names only a row with that host and that path. */
function pathsSaid(sentence: string): Set<string> {
  const out = new Set([...sentence.matchAll(/(?<![\w/])\/[\w\-./%~]*/g)].map((m) => m[0].replace(/[.,;:!?]+$/, '').toLowerCase()));
  for (const m of sentence.matchAll(/(?<![\w@.-])(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(\/[\w\-./%~]*)/gi)) {
    out.add(`@${m[1]!.toLowerCase().replace(/^www\./, '')}${m[2]!.replace(/(.)[.,;:!?]+$/, '$1').toLowerCase()}`);
  }
  if (/\bhome ?page\b/i.test(sentence)) out.add('/');
  return out;
}
/** CVL-959: a row's address as its host and path, as `pathsSaid` keeps one written out; null for a bare path. */
const addressOf = (v: string): string | null => {
  try { const u = new URL(v); return /^https?:$/.test(u.protocol) ? `@${u.host.toLowerCase().replace(/^www\./, '')}${u.pathname.toLowerCase()}` : null; } catch { return null; }
};
/** Does the sentence name this row word? A path by itself, a date or an hour as written, else words, never digits alone. */
function wordSaid(sentence: string, paths: ReadonlySet<string>, figureWords: ReadonlySet<string>, v: string): boolean {
  const path = pathOf(v);
  if (path !== null) {
    if (paths.size === 0) return false;
    if (paths.has(path.toLowerCase())) return true;
    const at = addressOf(v);
    return at !== null && paths.has(at);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return sentence.includes(v);
  if (/^\d{1,2}$/.test(v)) return new RegExp(`(?<!\\d)0?${Number(v)}:\\d\\d`).test(sentence);
  if (norm(v).trim().split(' ').every((w) => figureWords.has(w) || figureWords.has(`${w}s`))) return false;
  // CVL-527: an error is named by its message without its type ("the Illegal constructor error" is "TypeError: Illegal
  // constructor"), when the message is two words or more.
  const message = /^\w*(?:Error|Exception): (.+)$/.exec(v)?.[1];
  if (message && message.trim().split(/\s+/).length >= 2 && says(sentence, message)) return true;
  return /\p{L}/u.test(v) && says(sentence, v);
}

export function scopeFigures<F extends Scoped>(sentence: string, named: readonly F[], all: readonly F[], receipts: readonly ClaimReceipt[], time: Time): F[] {
  const filterOf = (r: ClaimReceipt, k: string) => r.query?.[k] ?? (r.query?.filters as Record<string, unknown> | undefined)?.[k];
  const filtered = new Set(receipts.flatMap((r, i) => FILTERS.some((k) => {
    const v = filterOf(r, k);
    return typeof v === 'string' && v !== '' && !says(sentence, v);
  }) ? [i] : []));

  const stated = time.dates.length + time.windows.length + time.periods.length > 0;
  const counted = (i: number) => windowsOf([receipts[i]!]).filter((w) => !w.previous);
  const inWindow = (i: number) => {
    const ws = counted(i);
    // CVL-880: a stated date may be the day a backlink snapshot was taken.
    const dated = [...ws, ...snapshotDays([receipts[i]!])];
    return dated.length > 0 && time.dates.every((d) => dateInWindows(d, dated)) && time.windows.every((p) => phraseMatches(p, ws))
      && time.periods.every((p) => periodMatches(p, ws));
  };
  // A window no receipt was counted over is rule 11's to refuse, in its own words. "The last 7 days" is the latest.
  let matching = stated ? receipts.flatMap((_, i) => (inWindow(i) ? [i] : [])) : [];
  if (time.windows.length && matching.length) {
    const latest = Math.max(...matching.map((i) => Math.max(...counted(i).map((w) => w.to))));
    matching = matching.filter((i) => counted(i).some((w) => w.to === latest));
  }
  const windowed = new Set(matching);

  // Rows: which are named, list by list.
  const paths = pathsSaid(sentence);
  const figureWords = new Set([...all.flatMap((f) => f.name.toLowerCase().split(/[^a-z0-9]+/)), 'visit', 'visits', 'session', 'sessions']);
  const listOf = (f: F) => `${f.receipt ?? ''}:${f.list ?? ''}`;
  const rows = new Map<string, Set<string[]>>();
  for (const f of all) {
    if (!f.row) continue;
    const set = rows.get(listOf(f)) ?? new Set<string[]>();
    rows.set(listOf(f), set.add(f.row));
  }
  // CVL-959: the same row under another attribution model is a copy of it, not another row.
  const modelOf = new Map(all.filter((f) => f.row && f.model).map((f) => [f.row!, f.model!]));
  const copy = (a: string[], b: string[]) => modelOf.has(a) && modelOf.has(b) && modelOf.get(a) !== modelOf.get(b) && twins(a, b);
  const namedRows = new Map<string, Set<string[]>>();
  for (const [list, set] of rows) {
    const said = [...set].flatMap((row) => row.filter((v) => wordSaid(sentence, paths, figureWords, v)).map((v) => ({ row, v })));
    // A word two rows share names neither, case aside (`email` and "Email" are one); a word inside a longer one said
    // ("paid" in "paid social") is that one's. A path several rows share names them all (a page's elements), and
    // the row's other words said ("side cart") pick among them.
    const same = (a: string, b: string) => norm(a) === norm(b);
    // CVL-959: the same row under another model is that row again (cvl_attribution's models side by side).
    const keep = said.filter(({ row, v }) => (pathOf(v) !== null || ![...set].some((other) => other !== row && !copy(other, row) && other.some((w) => same(w, v))))
      && !said.some((o) => !same(o.v, v) && norm(o.v).includes(norm(v))));
    const named = new Set(keep.map((x) => x.row));
    for (const path of new Set(keep.filter((x) => pathOf(x.v) !== null).map((x) => norm(x.v)))) {
      const onPath = [...new Set(keep.filter((x) => norm(x.v) === path).map((x) => x.row))];
      if (onPath.length < 2) continue;
      const score = (row: string[]) => new Set(row.filter((v) => pathOf(v) === null).flatMap((v) => norm(v).trim().split(' '))
        .filter((w) => w.length >= 3 && !figureWords.has(w) && says(sentence, w))).size;
      const top = Math.max(...onPath.map(score));
      if (top > 0) for (const row of onPath) if (score(row) < top) named.delete(row);
    }
    namedRows.set(list, named);
  }
  const totals = new Map<string, Set<number | undefined>>();
  for (const f of all) if (f.top) totals.set(totalName(f.name), (totals.get(totalName(f.name)) ?? new Set()).add(f.receipt));
  const ownScope = (i: number | undefined) => i !== undefined
    && ['device', 'country'].some((k) => typeof receipts[i]?.query?.[k] === 'string' && says(sentence, receipts[i]!.query[k] as string));
  const hasTotal = (f: F) => [...(totals.get(totalName(f.name)) ?? [])].some((j) => j === f.receipt || !ownScope(f.receipt));

  return named.filter((f) => {
    if (f.receipt !== undefined && (filtered.has(f.receipt) || (windowed.size > 0 && !windowed.has(f.receipt)))) return false;
    if (!f.row) return true;
    // CVL-959: a row that comes again (one per model) backs a sentence only when every copy gives this figure the same
    // value: then it is true whichever is meant. Copies that differ back nothing, named or not (strictly safer).
    // ponytail: a sentence naming the model ("first touch gave paid ads 3") is refused too; read the model's words if asked.
    if (f.model && all.some((g) => g.model && g.model !== f.model && g.name === f.name && g.value !== f.value && listOf(g) === listOf(f)
      && copy(g.row!, f.row!))) return false;
    if (namedRows.get(listOf(f))!.has(f.row)) return true;
    if (paths.size > 0 && f.row.some((v) => pathOf(v) !== null)) return false;
    return !hasTotal(f);
  });
}

/**
 * A numeral uses the rows its own clause names, when it names any: "Email visits were 680, while social brought 674"
 * puts 680 on the email row and 674 on social's, not either on either. Clauses split as the binding's do. Not the
 * [removed when published: a note that named a real site or a private business detail]
 * clause: a named page does not take the site-wide total of its rows' figure, and a stated device or country takes
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 */
export function clauseRows<F extends Scoped>(sentence: string, all: readonly F[], receipts: readonly ClaimReceipt[]) {
  const receiptsOf = new Map(receipts.map((r, i) => [i, r.query ?? {}]));
  const breaks = [...sentence.matchAll(/;|\b(?:and|but|while|whereas)\b/gi)].map((m) => m.index);
  const figureWords = new Set([...all.flatMap((f) => f.name.toLowerCase().split(/[^a-z0-9]+/)), 'visit', 'visits', 'session', 'sessions']);
  const pageTotals = new Set(all.filter((f) => f.row?.some((v) => pathOf(v) !== null)).map((f) => `${f.receipt}:${totalName(f.name)}`));
  // Once per clause: its text, the pages and devices or countries it says, and which rows it names.
  const clauses = new Map<string, { paths: Set<string>; said: Set<string>; names: (row: string[]) => boolean }>();
  const clauseAt = (span: { at: number; end: number }) => {
    const from = Math.max(0, ...breaks.filter((b) => b <= span.at));
    const to = Math.min(sentence.length, ...breaks.filter((b) => b >= span.end));
    const key = `${from}:${to}`;
    const known = clauses.get(key);
    if (known) return known;
    const text = sentence.slice(from, to);
    const paths = pathsSaid(text);
    const seen = new Map<string[], boolean>();
    const made = {
      paths,
      said: contextsSaid(text),
      names: (row: string[]) => seen.get(row) ?? seen.set(row, row.some((v) => wordSaid(text, paths, figureWords, v))).get(row)!,
    };
    clauses.set(key, made);
    return made;
  };
  return (span: { at: number; end: number }, bound: readonly F[]): F[] => {
    if (/\bof\s*$/i.test(sentence.slice(Math.max(0, span.at - 12), span.at))) return [...bound];
    const { paths, said, names } = clauseAt(span);
    const here = new Set(bound.filter((f) => f.row && names(f.row)).map((f) => f.row));
    let out = here.size ? bound.filter((f) => !f.row || here.has(f.row)) : [...bound];
    // [removed when published: a note that named a real site or a private business detail]
    // home page" is the site's total, not the home page's).
    if (paths.size) out = out.filter((f) => !(f.top && pageTotals.has(`${f.receipt}:${totalName(f.name)}`)));
    // A device or country said here: only a receipt filtered to it, a row of it, or a figure named for it ("phones_clicks").
    // [removed when published: a note that named a real site or a private business detail]
    if (said.size) {
      const covers = (f: F, c: string) => {
        if (f.name.toLowerCase().split(/[^a-z0-9]+/).some((w) => DEVICES[w] === c)) return true;
        if (f.row?.some((v) => contextOf(v) === c)) return true;
        const q = f.receipt !== undefined ? receiptsOf.get(f.receipt) : undefined;
        return ['device', 'country'].some((k) => { const v = q?.[k]; return typeof v === 'string' && contextOf(v) === c; });
      };
      // Final review of #1696: within a kind, any one said is enough ("Phones, unlike desktops, made 293 visits"); a device
      // [removed when published: a note that named a real site or a private business detail]
      const devices = [...said].filter((c) => DEVICE_CODES.has(c.replace(/^!/, '')));
      const countries = [...said].filter((c) => !DEVICE_CODES.has(c.replace(/^!/, '')));
      const kind = (cs: string[]) => (f: F) => {
        const yes = cs.filter((c) => !c.startsWith('!'));
        return yes.length ? yes.some((c) => covers(f, c)) : cs.length === 0;
      };
      out = out.filter((f) => kind(devices)(f) && kind(countries)(f));
    }
    return out;
  };
}
