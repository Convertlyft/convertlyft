/**
 * E1 (SPEED-SCALE-BUILD) — the privacy choke point of our recorder fork, and
 * (E4) the same rules the replay ingest re-runs on the server.
 *
 * Every text value and attribute the vendored Clarity recorder captures passes
 * through its `core/scrub.ts`, and in our default mode that file now hands it
 * here. The owner's rule (2026-10-11): recordings show the REAL page — its
 * words, prices and opening hours — with every typed value hidden and the
 * things a page prints about the person reading it removed.
 *
 * Upstream's default hid every word containing a digit, which hid prices
 * [removed when published: a note that named a real site or a private business detail]
 * see. It also let `mailto:`/`tel:` links, query strings and a search term
 * echoed back onto a results page straight through (E0 bake-off: every
 * candidate leaked those).
 *
 * MASKS KEEP SHAPE. A masked run becomes one `•` per character, spaces kept, so
 * the page still lays out like the page the visitor saw.
 */

/** One mask character per non-space character: the layout survives, the content does not. */
export function shapeMask(text: string): string {
  return text.replace(/\S/g, '•');
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
const DIGITS_RUN = /[+(]?\d[\d ().-]{5,}\d/g;
// CVL-753: an IBAN, spaced or not, any case: 2 letters, 2 digits, then 11-30 letters or digits, masked only
// when it passes ISO 13616 mod-97 (the first 4 moved to the end, letters as 10-35, remainder 1). A file id of that shape
// (`/uploads/AB12CD34EF56GH78IJ90.jpg`) fails it and is kept, so the replay keeps its image (#2089 review).
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/gi;
/** A match may run on into the next word ("… 7519 today"): without its last word, it is checked once more. */
function ibanMask(m: string): string {
  if (isIban(m)) return shapeMask(m);
  const n = m.replace(/ \S+$/, '');
  return isIban(n) ? shapeMask(n) + m.slice(n.length) : m;
}
function isIban(m: string): boolean {
  let x = 0;
  for (const c of m.slice(4) + m.slice(0, 4)) if (c > ' ') x = (x * (c > '9' ? 100 : 10) + parseInt(c, 36)) % 97;
  return x === 1;
}

/**
 * Values the visitor typed or searched for on this page. A results page that
 * prints "12 results for <what you typed>" echoes input back as page text, so
 * those strings are masked wherever they reappear. Bounded: the newest 50.
 */
const echoes: string[] = [];
const ECHO_MIN = 3;
const ECHO_MAX = 50;

/** Remember a value the visitor typed, so its echo on the page is masked too. */
export function rememberTyped(value: string): void {
  const v = typeof value === 'string' ? value.trim() : '';
  if (v.length < ECHO_MIN || v.length > 200 || echoes.includes(v)) return;
  echoes.push(v);
  if (echoes.length > ECHO_MAX) echoes.shift();
}

/** Query parameters that carry a search term. */
const SEARCH_PARAMS = ['q', 's', 'query', 'search', 'keyword', 'keywords', 'term', 'k', 'text'];

/** Seed the echo list from the page's own search parameters. */
export function rememberSearch(search: string): void {
  try {
    const params = new URLSearchParams(search);
    for (const name of SEARCH_PARAMS) {
      const v = params.get(name);
      if (v) rememberTyped(v);
    }
  } catch {
    /* a malformed query is no search term */
  }
}

/** Test seam. */
export function resetEchoesForTesting(): void {
  echoes.length = 0;
}

function maskEchoes(text: string): string {
  let out = text;
  for (const e of echoes) {
    if (out.toLowerCase().includes(e.toLowerCase())) {
      const re = new RegExp(e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      out = out.replace(re, shapeMask);
    }
  }
  return out;
}

/**
 * Page text, readable: emails, IBANs and any run of 9+ digits (a phone, a card, an account; a leading + with 7+) become
 * their shape; so does anything the visitor typed or searched for. Prices, times, dates and counts are shorter than a
 * phone number and survive. CVL-753: a run used to be masked only as a phone (9-15) or a Luhn card (13-19), so 20+
 * [removed when published: a note that named a real site or a private business detail]
 */
export function scrubText(text: string, keepPlainDigits = false): string {
  if (!text) return text;
  const out = text.replace(EMAIL, shapeMask).replace(IBAN, ibanMask).replace(DIGITS_RUN, (run: string, ...rest: unknown[]) => {
    const digits = run.replace(/\D/g, '');
    const d = digits.length;
    // CVL-698: an asset path's plain digit run (an id or a hash, no separators) is not a phone number a person wrote.
    // Review of #1950: not after a percent-encoded `+` (`/u/%2B971501234567/`), which is a phone's leading plus.
    // Owner Q63 (1 Nov): a card-shaped run (Luhn-valid, 13-19 digits) stays masked even in a path; about 1 in 10 long
    // numeric asset names is masked by design. An IBAN in a path is masked above, before this rule (CVL-753).
    if (keepPlainDigits && /^\d+$/.test(run) && !(d >= 13 && d <= 19 && luhn(digits))) {
      const at = rest[rest.length - 2] as number;
      if (!/%2b$/i.test((rest[rest.length - 1] as string).slice(Math.max(0, at - 3), at))) return run;
    }
    return (run.startsWith('+') && d >= 7) || d >= 9 ? shapeMask(run) : run;
  });
  return echoes.length > 0 ? maskEchoes(out) : out;
}

/** Owner Q63: the card-number checksum, for the one place a plain digit run is kept (an asset path, CVL-698). */
function luhn(d: string): boolean {
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = +d[d.length - 1 - i]!;
    if (i % 2) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return sum % 10 === 0;
}

/** Schemes whose whole point is a person's address or number. */
const PERSONAL_SCHEME = /^\s*(mailto|tel|sms|callto|whatsapp|skype|fax):/i;

/**
 * A link: `mailto:`/`tel:`-style links keep only their scheme; any other link
 * keeps its path and drops its query string and fragment (they carry tokens,
 * emails and search terms), apart from `utm_*` campaign tags.
 */
export function scrubLink(value: string): string {
  if (!value) return value;
  const scheme = PERSONAL_SCHEME.exec(value);
  if (scheme) return `${scheme[1]!.toLowerCase()}:${shapeMask(value.slice(scheme[0].length))}`;
  return scrubText(stripQuery(value));
}

/** Keep the address and path, keep `utm_*` tags, drop every other query value and the fragment. */
export function stripQuery(value: string): string {
  const hash = value.indexOf('#');
  const noHash = hash >= 0 ? value.slice(0, hash) : value;
  const q = noHash.indexOf('?');
  if (q < 0) return noHash;
  const kept = noHash
    .slice(q + 1)
    .split('&')
    .filter((p) => /^utm_[a-z]+=/i.test(p));
  return kept.length > 0 ? `${noHash.slice(0, q)}?${kept.join('&')}` : noHash.slice(0, q);
}

/**
 * mask_paths (BUG-20) for the recorder: the main tag's compiled rewrite, handed
 * to /rec.js at start. Null until set, and always null on the server — the
 * ingest has no page to resolve a relative link against.
 */
let pathMask: ((p: string) => string) | null = null;

export function setPathMask(fn: unknown): void {
  pathMask = typeof fn === 'function' ? (fn as (p: string) => string) : null;
}

/** The page being recorded. This module also runs on the server (no DOM types), so it is looked up, not assumed. */
function page(): { href: string; origin: string } | null {
  // CVL-476: an old engine has no globalThis at all (ReferenceError on a bare read); read it only behind typeof.
  const l = typeof globalThis === 'undefined' ? undefined : (globalThis as { location?: { href?: unknown; origin?: unknown } }).location;
  return l && typeof l.href === 'string' && typeof l.origin === 'string' ? { href: l.href, origin: l.origin } : null;
}

/** The key the main tag masks on (its `here()`): the path, plus a `#/` hash route. */
function routeOf(u: URL): string {
  return u.pathname + (u.hash.indexOf('#/') === 0 ? u.hash.split('?')[0]! : '');
}

/**
 * A same-site address on a masked route becomes its PATTERN — with no query and
 * no fragment, which could carry the very id the pattern hides. Everything else
 * (other routes, other sites, `mailto:`) is returned untouched for the usual rules.
 */
export function maskUrl(value: string): string {
  const here = page();
  if (!pathMask || !value || !here) return value;
  try {
    const u = new URL(value, here.href);
    if (u.origin !== here.origin) return value;
    const route = routeOf(u);
    const masked = pathMask(route);
    if (masked === route) return value;
    return (/^([a-z][a-z\d+.-]*:|\/\/)/i.test(value) ? u.origin : '') + masked;
  } catch {
    return value;
  }
}

/** Whether the page being recorded is on a masked route (its title is withheld there). */
export function maskedHere(): boolean {
  const here = page();
  if (!pathMask || !here) return false;
  try {
    const route = routeOf(new URL(here.href));
    return pathMask(route) !== route;
  } catch {
    return false;
  }
}

/** One `srcset` candidate's size marker (`360w`, `1.5x`), after the address. */
const SIZE_MARKER = /^([\s\S]*?)(\s+\d+(?:\.\d+)?[wx])?\s*$/;

/**
 * An image source or `srcset`: the address stays (playback needs it), personal data in it does not.
 * Each candidate is scrubbed on its own and its size marker kept (2026-10-17): scrubbed whole,
 * `x_360x.jpg?v=1600000000 360w` read as one phone-shaped run across the space, `360w` became
 * `•••w`, and the browser dropped the photo. A phone inside the address is still masked.
 */
/** A `src`: one address, scrubbed whole (review of #1950: a `, ` in its query is not a srcset separator). */
export function scrubSrc(value: string): string {
  return value ? scrubAddress(value).replace(EMAIL, shapeMask) : value;
}

export function scrubSource(value: string): string {
  if (!value) return value;
  // Review of #1950 r2: a candidate whose query or fragment has no size marker yet may run on past ", "
  // (`/a.jpg?name=Jane, 0501234567 2x`): the piece after it is still that query, so it gets the old rule. Fails safe: in
  // a valid srcset a next candidate's plain path run is then masked, as on master.
  let open = false;
  return value.split(/(,\s+)/).map((part, i) => {
    if (i % 2 === 1) return part;
    const [, address, size] = SIZE_MARKER.exec(part) as unknown as [string, string, string | undefined];
    const out = (open ? scrubText(address) : scrubAddress(address)).replace(EMAIL, shapeMask) + (size ?? '');
    open = !size && (open || /[?#]/.test(address));
    return out;
  }).join('');
}

/**
 * CVL-698 (2026-10-31): a 9-15 digit run in an asset address read as a phone, so `chunk.1234567890123.js` (a Gorgias
 * script) was stored masked and did not load in replays. The PATH keeps a plain digit run; a run written like a phone
 * (spaces, brackets, dashes, a leading +), every email and anything the visitor typed are masked as before. The query
 * and fragment are page text. Owner question Q14: this widens what is kept, so the PR is held until the owner answers.
 */
function scrubAddress(address: string): string {
  // Review of #1950: only the PATH keeps a plain digit run. A data: URI is content, not an address (the old rule, whole);
  // the scheme and host (`https://0501234567.example.com`) and the query and fragment are scrubbed as page text.
  // Review of #1950 r2: only an http(s) or relative address has a path to keep; data:, javascript:, blob: and any other
  // scheme is content, scrubbed by the old rule whole. The host (with leading space, or written with backslashes, as a
  // browser reads it) is page text.
  if (/^\s*[a-z][a-z\d+.-]*:/i.test(address) && !/^\s*https?:/i.test(address)) return scrubText(address);
  const authority = /^\s*(?:https?:)?[\\/]{2}[^/\\?#]*/i.exec(address)?.[0] ?? '';
  const rest = address.slice(authority.length);
  const cut = rest.search(/[?#]/);
  const path = cut < 0 ? rest : rest.slice(0, cut);
  return scrubText(authority) + scrubText(path, true) + (cut < 0 ? '' : scrubText(rest.slice(cut)));
}
