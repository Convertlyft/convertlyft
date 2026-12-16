// THE TOKENS CARD'S DECISIONS — pure, no fetch, no JSX, so every one of them is
// vitest-seamed (apps/web/tests/developer-tokens.test.ts) and the components
// stay mechanical. Developer redesign, app audit 2026-09-30
// (06-follow-up/developer).
//
// WHAT THIS FILE EXISTS TO STOP, each one measured on the page before it:
//   - A token read that failed, or answered 200 with something that is not a
//     list, rendered "No tokens issued" for a workspace holding a live token.
//     A person could then make a duplicate, or believe a leaked one was gone.
//   - Revoke was one click with its answer thrown away, so a refusal looked
//     exactly like success.
//   - Dates were ISO slices, a live token wore a green chip and an expired one
//     an amber chip — colour as decoration, which the voice law forbids.
//
// Every scope, title and count below is read off the manifest the server
// publishes or off the token rows it returns. Nothing is typed in here.

import { TWO_STEP_SENTENCE, isTwoStepRefusal } from './two-step';
import { siteClock, siteDay } from './reportZone';
import { CONNECTED_APP_SUFFIX } from './connected-apps';

/** Rows shown before "Show 25 more". */
export const PAGE_SIZE = 25;
/** The find field appears only once the list is longer than this. */
export const FIND_ABOVE = 10;
/** A live token this close to expiring is the one real warning on the page. */
export const WARN_DAYS = 7;
/**
 * The expiries offered. The server takes any whole number of days from 1 to
 * 366 and defaults to 90 (connect-server token-routes.ts, packages/db
 * api-tokens.ts DEFAULT_TOKEN_DAYS / MAX_TOKEN_DAYS); "1 year" sends 365.
 */
export const EXPIRY_CHOICES = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
];
export const DEFAULT_EXPIRY_DAYS = 90;

const DAY = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// One formatter for the page: toLocaleString builds a new one on every call (C26: ~10 ms of Developer's revisit).
const NUMBER = new Intl.NumberFormat('en-US');
const full = (n) => NUMBER.format(n);
const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * What a token read proved. ONLY a 200 whose body is `{tokens: [...]}` is a
 * list; everything else — a refusal, no answer, or vite's own index.html when
 * the dev proxy had no key for /api/tokens — is a failure, and a failure is
 * never shown as "none".
 */
export function tokenListRead(res) {
  if (res && res.status === 200 && Array.isArray(res.body?.tokens)) {
    return { state: 'ready', tokens: res.body.tokens };
  }
  return { state: 'failed', status: res?.status ?? 0 };
}

/**
 * CVL-388 S29: the Developer list holds personal access tokens only. AI apps connected by
 * signing in (" (connected app)") are listed, grouped, under AI apps.
 */
export function personalTokens(read) {
  if (!read || read.state !== 'ready') return read;
  const app = (t) => String(t.name ?? '').endsWith(CONNECTED_APP_SUFFIX);
  // QA-133: kept as a flag so Try these prompts knows an AI app can already reach this site.
  const appConnected = read.tokens.some((t) => app(t) && isLive(t, Date.now()));
  return { ...read, tokens: read.tokens.filter((t) => !app(t)), appConnected };
}

const isLive = (t, now) => !t.revoked_at && !(t.expires_at && Date.parse(t.expires_at) <= now);

/**
 * QA-133: "Make a token above first." Only a finished read can say there is none (a failed or
 * pending list proves nothing), and an AI app connected by signing in needs no token.
 */
export function needsToken(read, madeCount, now) {
  return read?.state === 'ready' && madeCount === 0 && !read.appConnected && !read.tokens.some((t) => isLive(t, now));
}

/** 'Aug 19, 2026', the site's day (TZ-1), so it never shifts with the viewer's clock. */
export function shortDate(iso) {
  const [y, m, d] = siteDay(iso).split('-');
  return `${MONTHS[Number(m) - 1]} ${Number(d)}, ${y}`;
}

/** 'Oct 4, 2026, 15:30' — the exact time on the site's clock, for the hover title. */
export function stamp(iso) {
  return `${shortDate(iso)}, ${siteClock(iso)}`;
}

/** Calendar days between two instants, counted on the site's dates. */
function dayGap(from, to) {
  const day = (x) => Math.floor(Date.parse(`${siteDay(x)}T00:00:00Z`) / DAY);
  return day(to) - day(from);
}

/** 'today' · 'yesterday' · 'N days ago' (up to 30) · the date · 'never'. */
export function lastUsedText(iso, now = new Date()) {
  if (!iso) return 'never';
  const d = dayGap(iso, now);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d <= 30) return `${d} days ago`;
  return shortDate(iso);
}

/** live, expired or revoked. Revoked wins: a person acted, and that is the fact. */
function stateOf(row, now) {
  if (row.revoked_at) return 'revoked';
  if (row.expires_at && new Date(row.expires_at).getTime() <= now.getTime()) return 'expired';
  return 'live';
}

/**
 * The Expires cell, which now carries the state too: 'in 43 days',
 * 'Expired Aug 20, 2026', 'Revoked Oct 1, 2026', 'Revoked just now'.
 *
 * `warn` is true ONLY for a live token with WARN_DAYS or fewer left — the one
 * place amber is a real warning. An expired token is the safety mechanism
 * working, so it is grey (`off`), never amber.
 */
export function expiryOf(row, now = new Date(), { justRevoked = false } = {}) {
  const state = stateOf(row, now);
  if (state === 'revoked') {
    return { text: justRevoked ? 'Revoked just now' : `Revoked ${shortDate(row.revoked_at)}`, title: stamp(row.revoked_at), warn: false, off: true };
  }
  if (!row.expires_at) return { text: 'never', title: null, warn: false, off: false };
  if (state === 'expired') {
    return { text: `Expired ${shortDate(row.expires_at)}`, title: stamp(row.expires_at), warn: false, off: true };
  }
  const d = dayGap(now, row.expires_at);
  const text = d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${full(d)} days`;
  return { text, title: stamp(row.expires_at), warn: d <= WARN_DAYS, off: false };
}

/** The caption beside the "Tokens" heading. Null while loading or after a failed read: no figure at all. */
export function liveCaption(read, now = new Date()) {
  if (!read || read.state !== 'ready') return null;
  if (read.tokens.length === 0) return 'None yet';
  const live = read.tokens.filter((t) => stateOf(t, now) === 'live').length;
  return live === 0 ? 'None live' : `${full(live)} live`;
}

const matches = (row, q) =>
  String(row.name ?? '').toLowerCase().includes(q) || (row.scopes ?? []).some((s) => String(s).toLowerCase().includes(q));

/**
 * The list as it is shown: live rows first, by last use (never-used last),
 * with a token made in this visit pinned to the top so it is not on page 26;
 * expired and revoked rows apart, for the fold, most recent first. The find
 * query narrows the live rows only, and `liveTotal` re-counts what matched so
 * "Showing 25 of N" never overstates.
 *
 * @param {any[]} rows
 * @param {Date} [now]
 * @param {{ pinned?: string[], query?: string, shown?: number }} [options]
 */
export function arrangeTokens(rows, now = new Date(), { pinned = [], query = '', shown = PAGE_SIZE } = {}) {
  const all = rows ?? [];
  const q = query.trim().toLowerCase();
  const used = (r) => (r.last_used_at ? Date.parse(r.last_used_at) : -Infinity);
  const pin = (r) => (pinned.includes(r.id) ? 1 : 0);
  const live = all
    .filter((r) => stateOf(r, now) === 'live')
    .sort((a, b) => pin(b) - pin(a) || used(b) - used(a) || Date.parse(b.created_at ?? 0) - Date.parse(a.created_at ?? 0));
  const ended = (r) => Date.parse(r.revoked_at ?? r.expires_at ?? 0);
  const off = all.filter((r) => stateOf(r, now) !== 'live').sort((a, b) => ended(b) - ended(a));
  const found = q ? live.filter((r) => matches(r, q)) : live;
  const page = found.slice(0, shown);
  return {
    live: page,
    liveTotal: found.length,
    more: Math.min(PAGE_SIZE, found.length - page.length),
    off,
    findable: all.length > FIND_ABOVE,
  };
}

/** '9 read scopes', and '· 1 that changes something' — the page's one word for writing. */
export function scopeSummary(scopes, writes) {
  const w = new Set(writes ?? []);
  const list = scopes ?? [];
  const writing = list.filter((s) => w.has(s)).length;
  const reads = list.length - writing;
  return {
    reads,
    writes: writing,
    readLabel: reads ? `${full(reads)} read ${plural(reads, 'scope', 'scopes')}` : null,
    writeLabel: writing ? `${full(writing)} that ${plural(writing, 'changes', 'change')} something` : null,
  };
}

/** The advertised scopes that only read, in published order: "Read everything". */
export function readScopes(manifest) {
  const writes = new Set(manifest?.scopes?.writes ?? []);
  return (manifest?.scopes?.advertised ?? []).filter((s) => !writes.has(s));
}

/** The advertised scopes that change something, in published order. */
export function writeScopes(manifest) {
  const writes = new Set(manifest?.scopes?.writes ?? []);
  return (manifest?.scopes?.advertised ?? []).filter((s) => writes.has(s));
}

/** What the create request asks for: every read scope, or the ticked ones in published order. */
export function scopesToSend(pick, ticked, manifest) {
  if (pick === 'read') return readScopes(manifest);
  if (pick === 'choose') return (manifest?.scopes?.advertised ?? []).filter((s) => ticked.includes(s));
  return [];
}

/** Why Create is off, said beside it; null when it is on. */
export function createBlocker(name, pick, ticked) {
  const named = String(name ?? '').trim().length > 0;
  const chosen = pick === 'read' || (pick === 'choose' && (ticked ?? []).length > 0);
  return named && chosen ? null : 'Name it and choose what it may do.';
}

/** 'Jan 3, 2027' — the date a token made now with `days` stops working. */
export function expiresOn(now, days) {
  return shortDate(new Date(new Date(now).getTime() + days * DAY).toISOString());
}

/**
 * The questions a scope answers: the titles of the MCP tools that need it,
 * tools needing ONLY this scope first, three shown and the rest kept for the
 * "and N more" control. When no tool needs it, the first endpoint's own
 * sentence. Titles are plain questions the manifest already publishes.
 */
export function scopeTools(scope, manifest) {
  const tools = (manifest?.tools ?? []).filter((t) => (t.scopes ?? []).includes(scope));
  const ordered = [...tools.filter((t) => t.scopes.length === 1), ...tools.filter((t) => t.scopes.length !== 1)];
  const titles = ordered.map((t) => t.title ?? t.name);
  if (titles.length > 0) return { shown: titles.slice(0, 3), rest: titles.slice(3), what: null };
  const routes = [...(manifest?.endpoints?.read ?? []), ...(manifest?.endpoints?.write ?? [])];
  const route = routes.find((r) => (r.scopes ?? []).includes(scope));
  return { shown: [], rest: [], what: route?.what ?? null };
}

const SIGNED_OUT = 'Your sign-in has run out. Sign in again, then try.';

/** A refused create, as a sentence. 400 carries the server's own sentence, already written for a person. */
export function createFailure(status, body) {
  if (status === 0) {
    return 'The connect service is not answering, so no token was created and nothing changed. Try again in a moment.';
  }
  if (status === 401 && body?.code === 'reauth_required') {
    return 'Creating a token needs a sign-in from the last 15 minutes. Sign out, sign in again, then create it. Nothing was created.';
  }
  if (status === 401) return SIGNED_OUT;
  if (isTwoStepRefusal(status, body)) return TWO_STEP_SENTENCE;
  if (status === 403) return 'Your seat cannot create tokens in this workspace. The owner can, or can give you API access.';
  if (status === 400 && (body?.detail || body?.error)) return body.detail ?? body.error;
  return `That did not go through (${status}). Nothing was created.`;
}

/**
 * What a revoke answer means. Anything but 200 and 404 leaves the token LIVE,
 * and says so, because a person who leaves believing a leaked token is dead
 * when it is not is the failure this dialog exists to prevent.
 */
export function revokeOutcome(status) {
  if (status === 200) return { kind: 'revoked', message: 'Revoked. Anything using it is refused from now on.' };
  if (status === 404) return { kind: 'gone', message: 'That token was already revoked or does not exist. The list below is current.' };
  if (status === 403) {
    return {
      kind: 'refused',
      severity: 'info',
      message: 'Your seat cannot revoke tokens in this workspace. The owner can, or can give you API access. The token is still live.',
    };
  }
  if (status === 401) return { kind: 'refused', severity: 'info', message: `${SIGNED_OUT} The token is still live.` };
  if (status === 0) return { kind: 'down', severity: 'error', message: 'The service did not answer, so the token is still live. Try again.' };
  return { kind: 'down', severity: 'error', message: `That did not go through (${status}), so the token is still live. Try again.` };
}
