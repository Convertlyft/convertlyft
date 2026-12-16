/**
 * The one spelling of "is this text safe to write down, and is this id an id"
 * (CVL-25 security batch, M4 / H4).
 *
 * Before this module every boundary had its own answer, and the gaps between
 * them were the finding: a NUL byte 500'd unhandled on /api/ingest (public key
 * — anyone), on the fully unauthenticated /api/waitlist, on /api/changes, and
 * through stage and workspace names, because `[^\s@]` and `typeof x ===
 * 'string'` both admit every C0 control character. A malformed uuid reached a
 * `uuid` column uncast and 500'd instead of returning the 404 the handler
 * already had.
 *
 * It lives in packages/db because that is the only layer BOTH the web routes
 * and the query modules already import — a second copy in apps/web is exactly
 * the drift this replaces. packages/db/src/board.ts's ref rule (compare as
 * text, never cast, miss -> 404) is the behaviour `isUuid` generalises.
 *
 * NO \u ESCAPES ANYWHERE IN THIS FILE, and none in its tests: the character
 * classes are built at runtime from code points. Editing tools have repeatedly
 * turned a typed escape sequence into the raw byte it names, which would put a
 * literal NUL in the source of the module whose job is to reject them.
 */

const TAB = 0x09;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const SPACE = 0x20;
const DEL = 0x7f;

function classFrom(ranges: ReadonlyArray<readonly [number, number]>): RegExp {
  const body = ranges
    .map(([lo, hi]) => `${String.fromCharCode(lo)}-${String.fromCharCode(hi)}`)
    .join('');
  return new RegExp(`[${body}]`);
}

/**
 * Characters that have no business in stored text: the C0 range minus tab,
 * newline and carriage return, plus DEL. NUL is the one that actually breaks
 * Postgres; the rest are terminal-escape material and are refused with it.
 * Line breaks stay legal — a change note is allowed to have them.
 */
export const CONTROL_CHARS = classFrom([
  [0x00, TAB - 1],
  [LINE_FEED + 1, CARRIAGE_RETURN - 1],
  [CARRIAGE_RETURN + 1, SPACE - 1],
  [DEL, DEL],
]);

/** The same set plus tab, newline and carriage return: the single-line fields
 *  (names, emails, keys) where a line break is only ever a smuggled second
 *  line. */
export const CONTROL_OR_NEWLINE = classFrom([
  [0x00, SPACE - 1],
  [DEL, DEL],
]);

/** Does this text carry a character no column should have to hold? */
export function hasControlChars(value: string): boolean {
  return CONTROL_CHARS.test(value);
}

/**
 * Collapse every run of whitespace — and every control character — to one
 * space, then trim. The load-bearing half of H4: a single-line quoted string
 * cannot open a new instruction block inside the prompt the product tells an
 * owner to paste into their AI coding agent.
 */
export function collapseWhitespace(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    out += code < SPACE || code === DEL ? ' ' : char;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * The same question asked of a whole JSON value: any string, at any depth, in
 * a key or in a value.
 *
 * The ingest payload's `properties` object is stored as jsonb, and Postgres
 * refuses a NUL inside one — so a single control byte anywhere in a nested
 * object 500'd a request that anyone holding the public key (which is in every
 * customer's page source) could send. Checking the serialized form does not
 * work: JSON.stringify ESCAPES control characters into the six harmless
 * characters of a backslash-u escape, so the scan has to walk the structure.
 */
export function hasControlCharsDeep(value: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (typeof value === 'string') return hasControlChars(value);
  if (Array.isArray(value)) return value.some((item) => hasControlCharsDeep(item, depth + 1));
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (hasControlChars(key) || hasControlCharsDeep(item, depth + 1)) return true;
    }
  }
  return false;
}

/** RFC 4122 shape. Ids are compared as text everywhere; this is the gate that
 *  keeps a non-uuid from reaching a `uuid` column and turning a 404 into a
 *  driver error. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** RFC 5321 maximum path length; anything longer is not an address. */
export const MAX_EMAIL_LENGTH = 254;

/**
 * The one email shape, used by waitlist, signup, reset and members. The old
 * `[^\s@]+@[^\s@]+\.[^\s@]+` admitted every C0 control character because `\s`
 * does not match NUL; /api/members checked only `includes('@')`.
 */
export function isEmail(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_EMAIL_LENGTH) return false;
  if (CONTROL_OR_NEWLINE.test(value)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/** The one message a boundary returns for a rejected address. */
export const EMAIL_ERROR = 'must be a valid email address';

/** Single-line text a customer typed (a workspace name, a stage name): no
 *  control characters, no line breaks, and a length the column can hold. */
export function isCleanLine(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    !CONTROL_OR_NEWLINE.test(value)
  );
}
