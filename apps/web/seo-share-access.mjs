// A SHARE LINK'S PASSWORD AND ITS VIEWS (SEO-1 story 31) — what the public
// read (seo-share.mjs) asks before it hands a stranger a report, and what it
// writes when it does.
//
// THE PASSWORD IS NEVER STORED. `hashPassword` keeps a salted scrypt digest in
// `seo_report_shares.password_hash` as `scrypt$N$r$p$<salt>$<digest>` (base64url,
// migration 0209). scrypt because it is in node:crypto (no dependency) and is
// memory-hard, so a stolen table is slow to guess at; the parameters ride the
// stored value, so they can be raised later without breaking a live link.
//
// THE COMPARISON IS CONSTANT-TIME. A guess is run through scrypt with the
// stored salt and parameters, and the two digests — the same length by
// construction — are compared with crypto.timingSafeEqual, never `===`, so how
// long a "no" takes says nothing about how close the guess was.
//
// WRONG GUESSES ARE RATE-LIMITED PER LINK. Each guess first RESERVES an attempt
// in one UPDATE that only succeeds while the link is under ATTEMPTS_PER_WINDOW
// guesses in the current WINDOW_MINUTES window (`ATTEMPT_SQL`); only then is
// the guess hashed. Reserving before comparing is what makes the limit hold
// under parallel guesses: Postgres serialises the UPDATEs on the row, so a
// burst of a hundred requests gets five comparisons, not a hundred. A right
// guess clears the count. The limit is per link and not per caller because a
// per-caller limit needs the caller's address, and this feature stores none.
// Its price: somebody holding the link without the password can lock it for
// one window. The token is 143 random bits, so that somebody was sent it.
//
// THE GUESS TRAVELS IN A POST BODY, never the address: an address lands in
// access logs and, without the page's no-referrer policy, in a Referer.

import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
/** Wrong guesses a link takes per window before it refuses to compare. */
export const ATTEMPTS_PER_WINDOW = 5;
export const WINDOW_MINUTES = 15;

const N = 16384;
const R = 8;
const P = 1;
const KEY_LENGTH = 32;
const SALT_BYTES = 16;
/** Parameters a stored value may name. Anything else is malformed, not slow. */
const N_ALLOWED = new Set([16384, 32768, 65536]);
const STORED_RE = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;

function scrypt(password, salt, keyLength, options) {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, { ...options, maxmem: 256 * options.N * options.r }, (error, key) =>
      (error ? reject(error) : resolve(key)));
  });
}

/** Why an agency's chosen password will not do, in a sentence, or null. */
export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) {
    return `A link's password needs at least ${PASSWORD_MIN} characters.`;
  }
  if (password.length > PASSWORD_MAX) return `A link's password needs to be ${PASSWORD_MAX} characters or fewer.`;
  return null;
}

/** The stored form of a password the caller has already checked with passwordProblem. */
export async function hashPassword(password) {
  const salt = randomBytes(SALT_BYTES);
  const digest = await scrypt(password, salt, KEY_LENGTH, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${digest.toString('base64url')}`;
}

/** Whether a guess is the password `stored` was made from. Never throws. */
export async function passwordMatches(guess, stored) {
  if (typeof guess !== 'string' || guess.length === 0 || guess.length > PASSWORD_MAX) return false;
  const parts = STORED_RE.exec(String(stored ?? ''));
  if (!parts) return false;
  const [n, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  if (!N_ALLOWED.has(n) || r !== R || p !== P) return false;
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (salt.length < SALT_BYTES || expected.length !== KEY_LENGTH) return false;
  try {
    const digest = await scrypt(guess, salt, KEY_LENGTH, { N: n, r, p });
    return timingSafeEqual(digest, expected);
  } catch {
    return false;
  }
}

/** The guess: the `password` string of a JSON body of at most a kilobyte. */
export function readPasswordBody(req, maxBytes = 1024) {
  return new Promise((resolve) => {
    let size = 0;
    let done = false;
    const chunks = [];
    const finish = (value) => {
      if (!done) {
        done = true;
        resolve(value);
      }
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        finish(null);
        req.destroy?.();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const password = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.password;
        finish(typeof password === 'string' ? password : null);
      } catch {
        finish(null);
      }
    });
    req.on('error', () => finish(null));
  });
}

// ── the two writes the public read makes ──────────────────────────────────

/** A window that began more than WINDOW_MINUTES ago, or never, is over. */
const WINDOW_OVER = `(password_window_started_at is null
                      or password_window_started_at <= now() - make_interval(mins => ${WINDOW_MINUTES}))`;

/**
 * Reserve one guess on link $1. Returns the stored hash when the guess may be
 * compared, and no row when the link has had its ATTEMPTS_PER_WINDOW guesses
 * this window. Every SET reads the row as it was before this UPDATE.
 */
export const ATTEMPT_SQL = `
  update seo_report_shares
     set password_attempts = case when ${WINDOW_OVER} then 1 else password_attempts + 1 end,
         password_window_started_at = case when ${WINDOW_OVER} then now() else password_window_started_at end
   where id = $1 and (${WINDOW_OVER} or password_attempts < ${ATTEMPTS_PER_WINDOW})
  returning password_hash`;

/**
 * The report was handed over: one more view, now, and a right guess clears the
 * count. This and the view count's two columns are everything a view stores
 * (migration 0209 says so in full).
 */
export const VIEWED_SQL = `
  update seo_report_shares
     set view_count = view_count + 1, last_viewed_at = now(),
         password_attempts = 0, password_window_started_at = null
   where id = $1`;
