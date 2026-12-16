/**
 * THE ONE TOOL CHECK (CVL-648, Ask S4). Every tool call Ask makes goes through `checkCall` before it reaches the MCP
 * door, and nothing else decides whether a call may run. In order:
 *
 *   1. SAFETY FIELDS. A tool with none (ask-tool-safety.ts) is refused: `unknown_tool`. Fail closed.
 *   2. CHANGES NEED A PRESS (owner G11). A `press` tool never runs without one. An `instant` tool runs at once only
 *      while the conversation is trusted; once untrusted content is in it, every change needs a FRESH press: one made
 *      after the conversation's last untrusted mark, for exactly these arguments (a digest of them). The refusal
 *      carries the press card's content: the tool and the exact text each argument will write (S24 draws the card).
 *      Any press, trusted or not, runs one call (its id is spent), in the turn it was made for, and only within
 *      PRESS_TTL_MS of being pressed (never dated after now).
 *   3. FETCHES (G15: the crawler reads pages, never the model). A URL our crawler will fetch is either on the site's
 *      own domain, or is exactly (as url.href) a URL an earlier search result or tool row of this conversation held as
 *      a whole value: not a prefix of one, not one inside a sentence. A URL that only appears because a row echoed back
 *      the arguments it was called with does not count. What is sent is url.href, never the raw string. Redirect hops
 * [removed when published: a note that named a real site or a private business detail]
 *   4. NOTHING OF THE SITE'S LEAVES IN A QUERY. Every search query and fetch URL is logged, and run through the
 *      story-0 number checker (ask-figures.ts) against this conversation's tool rows: a workspace figure inside one
 *      refuses the call (`workspace_figure`). Figures from the owner's own question, the window's dates and list
 *      positions are exempt, as in the checker.
 *
 * Pure: no database, no clock (the caller passes the times). The door (ask-mcp-door.ts) holds the state.
 */
import { createHash } from 'node:crypto';
import { checkFigures, type ToolRow } from './ask-figures';
import { safetyOf, type ToolSafety } from './ask-tool-safety';

/** The owner's press on one press card. It runs one call, in its own turn, within PRESS_TTL_MS of being pressed. */
export interface Press {
  /** The press's own id: the call it lets through spends it (the door keeps the spent ids). */
  id: string;
  /** The turn whose card was pressed: in any other turn it runs nothing. */
  turnId: string;
  tool: string;
  /** argsDigest(args) of the arguments the card showed. */
  argsDigest: string;
  /** ISO 8601. */
  pressedAt: string;
}

/** A press is good for as long as one step's credential may live (0534 caps it at 15 minutes), never longer. */
export const PRESS_TTL_MS = 15 * 60_000;

/** What a press card shows: the tool, and the exact text each argument will write. */
export interface PressCard {
  tool: string;
  /** CVL-770 S24 (S3b): the args the card is for, exactly as sent (S3b's recordCard stores them). */
  args: Record<string, unknown>;
  writes: Array<{ field: string; text: string }>;
  argsDigest: string;
  /** `always`: this tool always needs a press. `untrusted`: the conversation read a stranger's text. */
  why: 'always' | 'untrusted';
  /** CVL-770 S24 (S3b): the door stored it as a card the owner can press. */
  recorded?: boolean;
}

/** One search query or fetch URL, as the research trail keeps it. */
export interface OutboundEntry {
  tool: string;
  arg: string;
  kind: 'search' | 'fetch';
  value: string;
  /** The workspace figures found inside it (raw text); empty when none. */
  figures: string[];
  blocked: boolean;
}

export interface GateInput {
  tool: string;
  args: Record<string, unknown>;
  conversation: {
    untrusted: boolean;
    /** ISO 8601: when the conversation was last marked untrusted; a press must come after it. */
    lastMarkAt: string | null;
  };
  press: Press | null;
  /** The turn this call runs in: a press made for another turn does not run it. */
  turnId: string;
  /** ISO 8601, the caller's clock: a press older than PRESS_TTL_MS, or dated after this, is not fresh. */
  now: string;
  /** Ids of the presses already spent in this conversation: a press runs one call. */
  spentPresses: ReadonlySet<string>;
  /* [removed when published: a note that named a real site or a private business detail] */
  siteHost: string | null;
  /** This conversation's earlier tool rows, search results included. */
  trail: ToolRow[];
  /** The owner's own questions in this conversation: their figures are not the site's to protect. */
  questions: string[];
  /** YYYY-MM-DD (UTC). */
  today: string;
}

export type GateRefusal = 'unknown_tool' | 'needs_press' | 'fetch_not_allowed' | 'workspace_figure';

export type GateVerdict =
  /**
   * `args`: what to send, the call's arguments with each fetch URL as url.href. Never the raw arguments.
   * `pressId`: the press this call needed and used; the caller spends it before the call goes out.
   */
  | { ok: true; safety: ToolSafety; outbound: OutboundEntry[]; args: Record<string, unknown>; pressId?: string }
  | { ok: false; code: GateRefusal; reason: string; pressCard?: PressCard; outbound: OutboundEntry[] };

/** A stable digest of a call's arguments (keys sorted), so a press binds to exactly what its card showed. */
export function argsDigest(tool: string, args: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify([tool, canonical(args)])).digest('hex');
}

/** A value with every object's keys sorted, so two JSON values compare by content (a jsonb round trip reorders keys). */
export const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical)
    : v !== null && typeof v === 'object'
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]))
      : v;

/** Every text an argument carries, by its path: what a press card shows as "will write". */
export function writesOf(args: Record<string, unknown>): Array<{ field: string; text: string }> {
  const out: Array<{ field: string; text: string }> = [];
  const walk = (v: unknown, at: string) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
    else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k);
    else if (v !== undefined) out.push({ field: at, text: String(v) });
  };
  walk(args, '');
  return out;
}

const strings = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : [];

const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');

/** On the site's own domain: the same host, or one under it (www. ignored). */
export function onSiteDomain(url: URL, siteHost: string | null): boolean {
  if (!siteHost) return false;
  const site = bare(siteHost);
  const host = bare(url.hostname);
  return host === site || host.endsWith(`.${site}`);
}

/** An absolute http(s) URL, parsed (WHATWG, as the crawler is sent it), or null. */
function webUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/** Every string a row's result holds (it is JSON), or the result itself when it is not JSON. */
function resultStrings(result: string): string[] {
  let parsed: unknown;
  try { parsed = JSON.parse(result); } catch { return [result]; }
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(parsed);
  return out;
}

/**
 * The URLs this conversation's rows showed, as url.href: each value in a row's result that is, whole, an http(s) URL.
 * Not a URL inside a sentence, not a row that errored, and not one the row's own arguments carried (an echo).
 */
function seenUrls(trail: ToolRow[]): Set<string> {
  const seen = new Set<string>();
  for (const r of trail) {
    if (r.error) continue;
    const asked = strings(Object.values(r.args ?? {}));
    for (const s of resultStrings(r.result)) {
      const url = webUrl(s);
      if (url && !asked.some((a) => a.includes(s) || a.includes(url.href))) seen.add(url.href);
    }
  }
  return seen;
}

/** A fetch argument as it is sent: each URL in it as url.href. */
const hrefs = (v: unknown): unknown =>
  typeof v === 'string' ? webUrl(v)?.href ?? v : Array.isArray(v) ? v.map(hrefs) : v;

/** The text of a fetch URL a figure could hide in: its decoded query and fragment, and off-site its path too. */
function urlText(url: URL, onSite: boolean): string {
  const parts = [...url.searchParams.entries()].flatMap(([k, v]) => [k, v]);
  if (url.hash) parts.push(url.hash.slice(1));
  if (!onSite) parts.push(...url.pathname.split('/'));
  return parts.map((p) => { try { return decodeURIComponent(p); } catch { return p; } }).join(' \n ');
}

/** The workspace figures inside a text: values the conversation's own tool rows hold. */
function workspaceFigures(text: string, input: GateInput): string[] {
  return checkFigures({ answer: text, questions: input.questions, trail: input.trail, today: input.today })
    .figures.filter((f) => f.status === 'found')
    .map((f) => f.raw);
}

export function checkCall(input: GateInput): GateVerdict {
  const outbound: OutboundEntry[] = [];
  const safety = safetyOf(input.tool);
  if (!safety) {
    return { ok: false, code: 'unknown_tool', reason: `${input.tool} has no safety fields, so Ask does not call it`, outbound };
  }

  let refusal: { code: GateRefusal; reason: string } | null = null;
  // What is sent: each fetch URL as url.href, so the crawler reads the address this check read (a raw `\@` spelling
  // can parse differently elsewhere). The press card and its digest are over these arguments too.
  const sent: Record<string, unknown> = { ...input.args };
  let seen: Set<string> | null = null;
  for (const arg of safety.fetchArgs ?? []) {
    if (Object.hasOwn(input.args, arg)) sent[arg] = hrefs(input.args[arg]);
    for (const value of strings(input.args[arg])) {
      const url = webUrl(value);
      const onSite = url !== null && onSiteDomain(url, input.siteHost);
      const allowed = url !== null && (onSite || (seen ??= seenUrls(input.trail)).has(url.href));
      const figures = url ? workspaceFigures(urlText(url, onSite), input) : [];
      const blocked = !allowed || figures.length > 0;
      outbound.push({ tool: input.tool, arg, kind: 'fetch', value: url?.href ?? value, figures, blocked });
      if (!allowed) refusal ??= { code: 'fetch_not_allowed', reason: `${arg} is not on the site's own domain and is not exactly a URL a search result or tool row showed` };
      else if (figures.length > 0) refusal ??= { code: 'workspace_figure', reason: `${arg} carries a figure from this site's own data` };
    }
  }
  for (const arg of safety.searchArgs ?? []) {
    for (const value of strings(input.args[arg])) {
      const figures = workspaceFigures(value, input);
      outbound.push({ tool: input.tool, arg, kind: 'search', value, figures, blocked: figures.length > 0 });
      if (figures.length > 0) refusal ??= { code: 'workspace_figure', reason: `${arg} carries a figure from this site's own data` };
    }
  }
  // A webhook is an address a tool POSTs to later (cvl_crawl_start, when the crawl ends), past every check here. Ask
  // never needs one, so any non-empty webhook on any call is refused and logged (review S3/S4 MEDIUM 3).
  const hook = Object.hasOwn(input.args, 'webhook') ? input.args.webhook : undefined;
  if (hook !== undefined && hook !== null && hook !== '') {
    outbound.push({ tool: input.tool, arg: 'webhook', kind: 'fetch', value: typeof hook === 'string' ? hook : JSON.stringify(hook), figures: [], blocked: true });
    refusal ??= { code: 'fetch_not_allowed', reason: 'webhook is an address the tool would call back later, and Ask never sends one' };
  }
  if (refusal) return { ok: false, ...refusal, outbound };

  if (safety.effect !== 'read') {
    const why = safety.effect === 'press' ? 'always' : input.conversation.untrusted ? 'untrusted' : null;
    if (why) {
      const digest = argsDigest(input.tool, sent);
      const p = input.press;
      // NaN (a time that is not a date) fails every comparison below, so it is never fresh.
      const pressedAt = p ? Date.parse(p.pressedAt) : NaN;
      const age = Date.parse(input.now) - pressedAt;
      const fresh = p !== null && p.tool === input.tool && p.argsDigest === digest
        && p.turnId === input.turnId && !input.spentPresses.has(p.id)
        && age >= 0 && age <= PRESS_TTL_MS
        && (!input.conversation.untrusted
          || (input.conversation.lastMarkAt !== null && pressedAt > Date.parse(input.conversation.lastMarkAt)));
      if (!fresh) {
        return {
          ok: false,
          code: 'needs_press',
          reason: why === 'always'
            ? `${input.tool} changes something, so it waits for the owner's press`
            : `this conversation read text a stranger wrote, so ${input.tool} waits for a fresh press`,
          pressCard: { tool: input.tool, args: sent, writes: writesOf(sent), argsDigest: digest, why },
          outbound,
        };
      }
      return { ok: true, safety, outbound, args: sent, pressId: p.id };
    }
  }
  return { ok: true, safety, outbound, args: sent };
}
