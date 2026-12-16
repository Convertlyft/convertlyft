// EVERY `throw` IN THIS FILE IS RENDERED TO AN OWNER. seo-server answers a
// thrown validator with { error: 'bad_request', reason: error.message }, and
// seoApi's seoFailureLine prefers that reason over its own copy — so these
// messages are Alert text on the SEO tab, not log lines. Write them as
// sentences that say what was refused, what the limit is, and what to do.
//
// The guards the SEO service runs before it touches the database or spends:
// environment resolution, the per-day budget gate, and input validation at the
// /seo/action boundary — plus the three coercions the
// handlers use to keep an unreadable provider field out of the database.
//
// Split out of seo-server.mjs unchanged. These are the only thing standing
// between a JSON body from the browser and a paid provider request, so they
// throw rather than coerce: a bad domain that quietly became a lookup of
// something else would be a charge for an answer about the wrong site.
import { nextUtcMidnight, siteZone } from './site-clock.mjs';
import { CRED_FILE, credFileText } from './cred-file.mjs';
import { MAX_SERP_TASK_DEPTH, normaliseDepth, normaliseDomain } from './seo-client.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';


/** Platform safety net when no per-workspace ceiling is set — the same
 *  number packages/db/src/operator-budget.ts uses, kept in sync by the
 *  server test. */
export const DEFAULT_DAILY_OPERATOR_COST_CAP_USD = 5;

/**
 * Environment resolution — the connect-server resolveEnv pattern (process.env
 * over the credentials file), plain JS. Values are never logged; names only.
 */
export function resolveEnv(overrides = process.env, credPath = CRED_FILE) {
  const env = {};
  // No credentials file (or a test process, CVL-1037) is not fatal: every consumer fails closed.
  const text = credFileText(credPath) ?? '';
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0 && /^[A-Z0-9_]+$/.test(line.slice(0, i))) env[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

// ── The budget gate ─────────────────────────────────────────────────────────

/**
 * The per-day hard stop, decided BEFORE any paid call. `usdMax` is the
 * worst-case quote for the call about to be made (from the live price map
 * when we hold it, the pinned rates otherwise). Refusing is a sentence, not
 * a code: the owner reads what was not bought and why.
 */
export function budgetGate({ spendUsd, capUsd, usdMax }) {
  // CVL-446 #7 (owner decision 2026-10-22): the reason names today's limit for paid search data, never a dollar
  // spend, cap or headroom (owner-words DAILY_LIMIT; the $ stays in the server logs).
  if (spendUsd >= capUsd) {
    return { action: 'abort', reason: 'Today’s limit for paid search data is used up, so nothing more was bought today. New search data comes back at midnight, site time, or move up a plan step for a higher daily limit.' };
  }
  if (Number.isFinite(usdMax) && usdMax > 0 && spendUsd + usdMax > capUsd) {
    return { action: 'abort', reason: 'This pull would go past today’s limit for paid search data, so it was not bought. It comes back at midnight, site time.' };
  }
  return { action: 'proceed' };
}

/**
 * 0245 — the ceiling ABOVE the site's own: today's platform-wide vendor spend
 * (every workspace, UTC day), read by one SQL function, `cvl_spend_block`, so
 * the JS and TS gates cannot disagree. Credits never block (0451, CVL-448):
 * they are a hidden cost meter. Null = go.
 */
export const DEFAULT_PLATFORM_DAILY_COST_CAP_USD = 20;

export function platformCapUsd(env = process.env) {
  const v = Number(env.CVL_PLATFORM_DAILY_COST_CAP_USD);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_PLATFORM_DAILY_COST_CAP_USD;
}

export async function spendBlock(pool, ws, env = process.env) {
  const { rows } = await pool.query('select cvl_spend_block($1, $2::numeric) as block', [ws, platformCapUsd(env)]);
  return blockRefusal(pool, ws, rows[0]?.block ?? null);
}

/**
 * CVL-391 (0539): the platform day, RESERVED. Holds `usdMax` against today's platform spend under one advisory lock, so
 * concurrent paid steps cannot each pass the check and overshoot it, and a step whose worst case would cross the cap is
 * refused before the vendor is asked. A suspended account is refused first, as spendBlock refuses it. Answers
 * { hold } — let go with releasePlatformSpend once the cost is on vendor_calls — or spendBlock's refusal.
 */
export async function holdPlatformSpend(pool, ws, usdMax, env = process.env) {
  const { rows } = await pool.query('select cvl_hold_platform_spend($1, $2::numeric, $3::numeric) as r', [ws, usdMax, platformCapUsd(env)]);
  const r = rows[0]?.r ?? {};
  // No hold and no block we know: closed, as the platform ceiling.
  return r.hold ? { hold: r.hold } : (await blockRefusal(pool, ws, r.block)) ?? (await blockRefusal(pool, ws, 'platform'));
}

/**
 * CVL-712: one /seo/action, with every platform hold its presses took released when it ends, whatever it returns or
 * throws (seo-server.mjs handleAction). One release point for all the paid handlers, so none can forget its finally.
 */
export async function withPlatformHolds(pool, fn) {
  const holds = [];
  try {
    return await actionHolds.run(holds, fn);
  } finally {
    for (const hold of holds) await releasePlatformSpend(pool, hold);
  }
}

/**
 * The paid prelude's platform step: holds `usdMax` for the rest of the action (withPlatformHolds lets go), and answers
 * spendBlock's refusal or null. Outside an action there is nobody to let go, so it is a check that keeps nothing.
 */
export async function holdForAction(pool, ws, usdMax, env = process.env) {
  // A worst case of 0, below 0 or not a number holds nothing, so it buys nothing: refused, as 0539 refuses it (review
  // of #1943, finding 6). Check now holds its quote since #1943, so no press passes 0.
  if (!(usdMax > 0)) return blockRefusal(pool, ws, 'platform');
  const held = await holdPlatformSpend(pool, ws, usdMax, env);
  if (!held.hold) return held;
  const holds = actionHolds.getStore();
  if (holds) holds.push(held.hold);
  else await releasePlatformSpend(pool, held.hold);
  return null;
}
const actionHolds = new AsyncLocalStorage();

/** A release that fails only leaves the hold to lapse after 15 minutes (0539): never the step's failure. */
export async function releasePlatformSpend(pool, hold) {
  if (!hold) return;
  try {
    await pool.query('select cvl_release_platform_spend($1)', [hold]);
  } catch (error) {
    console.error(`[spend] platform hold ${hold} not released (it lapses in 15 min): ${error?.message ?? error}`);
  }
}

async function blockRefusal(pool, ws, block) {
  // 0259 (admin A7): checked first, as the SQL checks it first.
  if (block === 'suspended') {
    return {
      error: 'account_suspended',
      reason: 'This account is suspended by Convertlyft, so nothing was bought. ' +
        'Write to support@convertlyft.example to find out why.',
    };
  }
  // A database before 0451 may still answer 'credits'; it reads as go (CVL-448).
  if (block === 'platform') {
    return {
      error: 'platform_cap',
      reason: 'Paid pulls are paused across Convertlyft while we check spending, so nothing was bought. ' +
        `They resume at ${nextUtcMidnight(await siteZone(pool, ws))}.`, // S2-1: the cap's UTC day, on the site's clock
    };
  }
  return null;
}

// ── Input validation (system boundary) ──────────────────────────────────────

export const DOMAIN_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
export const LANG_RE = /^[a-z]{2,3}$/;
// PER MARKET, not per workspace. seo_rank_targets is keyed on
// (workspace_id, location_code, language_code, device) and the keyword array
// belongs to that row, so cleanKeywords is validating ONE market's list — a
// site tracked in three countries may legitimately hold 600 keywords. Any
// copy built from this number has to say "per market" or it reports a limit
// the owner has not reached.
const MAX_KEYWORDS = 200;

export function cleanDomain(value) {
  const domain = normaliseDomain(String(value ?? ''));
  if (!DOMAIN_RE.test(domain)) throw new Error('That does not look like a domain. Use the bare hostname, like calmshop.example.');
  return domain;
}

export function cleanKeywords(value) {
  if (!Array.isArray(value)) throw new Error('The keyword list did not arrive as a list, so nothing was saved.');
  const out = [
    ...new Set(
      value
        .map((k) => String(k ?? '').trim().toLowerCase())
        .filter((k) => k.length > 0 && k.length <= 120),
    ),
  ];
  if (out.length > MAX_KEYWORDS) throw new Error(
      `Rank tracking holds ${MAX_KEYWORDS} keywords per market and that list has ${out.length}. ` +
        `Remove ${out.length - MAX_KEYWORDS} and save again — nothing was changed.`,
    );
  return out;
}

export function cleanLocale(body) {
  const locationCode = Number(body.location_code);
  const languageCode = String(body.language_code ?? '').trim().toLowerCase();
  if (!Number.isInteger(locationCode) || locationCode <= 0) throw new Error('That country was not recognised, so nothing was saved. Pick one from the list.');
  if (!LANG_RE.test(languageCode)) throw new Error('That language was not recognised, so nothing was saved. Pick one from the list.');
  return { locationCode, languageCode };
}

export function cleanDepth(value) {
  const depth = Number(value);
  if (!Number.isFinite(depth) || depth <= 0 || depth > MAX_SERP_TASK_DEPTH) {
    throw new Error(
      `Depth has to be between 1 and ${MAX_SERP_TASK_DEPTH} results, so nothing was saved.`,
    );
  }
  return normaliseDepth(depth);
}

export function cleanDevice(value) {
  const device = String(value ?? '').toLowerCase();
  if (device !== 'desktop' && device !== 'mobile') throw new Error('A rank check runs on desktop or on mobile, so nothing was saved.');
  return device;
}

export function numOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function strOrNull(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function parseDate(value) {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString().slice(0, 10);
}

// The /seo/action body reader, moved here from seo-server.mjs when S29's log
// route needed the lines (that file sits at the 500-line ceiling
// seo-money-boundary.test.ts holds every seo-*.mjs to). It is input
// validation at the boundary, which is what this file already holds.
const MAX_BODY = 64 * 1024;

/** `maxBytes`: S31's white-label save carries a logo, so it asks for more. */
export function readJsonBody(req, maxBytes = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}
