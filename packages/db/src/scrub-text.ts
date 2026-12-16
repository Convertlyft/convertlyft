/**
 * scrubText — server-side masking of text captured from a visitor's browser before it is fenced
 * into a fix brief (docs/design/errors-room-2026-09-25.md §10, Task 14). Today an error message
 * is only truncated (tracker.ts:2618, :2702); nothing masks an email, a phone number, a
 * card-like digit run, a JWT, a bearer token, a `key=value` secret, or a query string that a
 * visitor's own error text happens to carry.
 *
 * Pure regex, no network, no model. Order matters: the more specific, structured patterns (JWT,
 * bearer token, card number) run before the looser ones (phone number) so a token or a card
 * number is masked whole rather than partially eaten by a looser match first, and a query
 * string's `key=value` pairs are stripped before the standalone `key=value` pass runs over
 * whatever text is left outside a query string.
 *
 * This is a DIFFERENT fence from `asUntrustedData` (./untrusted.ts): that one wraps a whole
 * payload for an LLM prompt with labelled `<<<UNTRUSTED-DATA ...>>>` markers. `scrubText` never
 * wraps anything — it redacts specific substrings in place, so the surrounding sentence (and
 * later, `fenceData` in ./fix-brief.ts) still reads naturally.
 */

const JWT_RE = /\bey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/**
 * 13-19 digits (the range real card networks use), optionally grouped by a single space or
 * dash. Never glued to a path (`/products/44008351437271`) or a longer word — the boundary
 * excludes a preceding/following word character or slash — and even inside those boundaries,
 * only a run that PASSES A LUHN CHECK is masked, so an ordinary id that happens to fall in the
 * digit-count range (a Shopify product id, an order number) is left alone.
 */
const CARD_CANDIDATE_RE = /(?<![\w/@.-])(?:\d[ -]?){13,19}(?!\w)/g;
/**
 * A phone number either leads with `+` (international) or is grouped with spaces/dashes in the
 * way a phone number actually is (never a dot — `128.0.6613.1200` is a version string, not a
 * phone number) — and never glued to a path or a longer word, same boundary as the card check.
 */
const PHONE_RE = /(?<![\w@./-])(?:\+\d(?:[\s-]?\d){6,14}|\d{2,4}(?:[\s-]\d{2,4}){2,5})(?!\w)/g;
/**
 * CVL-754: an unbroken run of 9+ digits, with the same boundary (never glued to a path or a longer word, so
 * `/products/44008351437271` stays). PHONE_RE above only reads a + number or a grouped one, so a local number
 * written whole (`0501234567`), two of them, or a long account number reached the brief as they were. A bare epoch
 * (`1730582400000`) is such a run too; an ISO timestamp, a dotted version and a line:col are not.
 */
const LONG_DIGITS_RE = /(?<![\w@./-])\d{9,}(?!\w)/g;
/**
 * CVL-754: a phone with its area code in parentheses (`(050) 1234567`, `(04) 123 4567`), 9+ digits in all. The tail is
 * phone-shaped (3 digits, then 3-4), so a status code before a date or an epoch keeps its code: `(404) 2026-11-02`
 * stays and `(503) 1730582400` only loses the epoch (#2094 review).
 */
const PAREN_PHONE_RE = /(?<![\w@./-])\(\d{2,4}\)\s?\d{3}[\s-]?\d{3,4}(?![\d-])/g;
/**
 * CVL-754: an IBAN, spaced or not, any case (2 letters, 2 digits, 11-30 letters or digits), only when it passes
 * ISO 13616 mod-97, as the recording scrub (rec-scrub.ts, CVL-753): a file id of that shape in an error's URL stays.
 */
const IBAN_RE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/gi;
function isIban(m: string): boolean {
  let x = 0;
  for (const c of m.slice(4) + m.slice(0, 4)) if (c > ' ') x = (x * (c > '9' ? 100 : 10) + parseInt(c, 36)) % 97;
  return x === 1;
}
/** A match may run on into the next word ("… 7519 rejected"): without its last word, it is checked once more. */
function ibanMask(m: string): string {
  if (isIban(m)) return '[iban]';
  const n = m.replace(/ \S+$/, '');
  return isIban(n) ? `[iban]${m.slice(n.length)}` : m;
}
const QUERY_STRING_RE = /\?[A-Za-z0-9_.%+-]+=[^\s'"<>]*(?:&[A-Za-z0-9_.%+-]+=[^\s'"<>]*)*/g;
/**
 * Any key name that CONTAINS one of these fragments, not just a name that equals one exactly —
 * `\b(?:token|...)\b` alone misses `sessionToken` and `client_secret`: there is no `\b` word
 * boundary between "session" and "Token" (camelCase) or across an underscore (`_` is a word
 * character), so the old exact-alternation list silently passed those through.
 */
const SECRET_NAME_FRAGMENT = 'token|secret|password|passwd|api[_-]?key|session|auth|signature|credential';
const SECRET_KV_RE = new RegExp(`\\b([\\w-]*(?:${SECRET_NAME_FRAGMENT})[\\w-]*\\s*[:=]\\s*)([^\\s,;&"']+)`, 'gi');

/** Standard mod-10 (credit card) checksum — the load-bearing test for "is this actually a card number" rather than any 13-19 digit run. */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

export function scrubText(text: string): string {
  if (typeof text !== 'string' || text === '') return typeof text === 'string' ? text : '';
  let out = text;
  out = out.replace(JWT_RE, '[token]');
  out = out.replace(BEARER_RE, 'Bearer [token]');
  out = out.replace(EMAIL_RE, '[email]');
  out = out.replace(IBAN_RE, ibanMask);
  out = out.replace(CARD_CANDIDATE_RE, (match) => (passesLuhn(match.replace(/\D/g, '')) ? '[card]' : match));
  // #2094 review: a + written URL-encoded (%2B971…) reads as the + it is, so the phone rules below see it.
  out = out.replace(/%2B(?=\d)/gi, '+');
  out = out.replace(PAREN_PHONE_RE, (match) => (match.replace(/\D/g, '').length >= 9 ? '[phone]' : match));
  // #2094 review: an ISO date (2026-11-02) is three digit groups to PHONE_RE, but it is a date, never a phone.
  out = out.replace(PHONE_RE, (match) => (/^\d{4}-\d{2}-\d{2}$/.test(match) ? match : '[phone]'));
  out = out.replace(LONG_DIGITS_RE, '[number]');
  out = out.replace(QUERY_STRING_RE, '?[redacted]');
  out = out.replace(SECRET_KV_RE, (_match, prefix: string) => `${prefix}[redacted]`);
  return out;
}
