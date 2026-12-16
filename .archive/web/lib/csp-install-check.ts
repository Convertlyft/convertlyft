import { navigationVerdict, type AddressLookup } from './ssrf-guard';
import { pinnedFetch } from '../../../packages/operator/src/pinned-fetch';
import {
  CSP_CONNECT_CHAIN,
  CSP_SCRIPT_CHAIN,
  cspDecide,
} from './seo-connector-health';
import { rateLimit } from './rate-limit';

/**
 * CVL-104 — telling "blocked by CSP" apart from "never installed".
 *
 * The live check reported the same waiting state whether the snippet was never
 * pasted, pasted wrongly, or pasted perfectly and refused by the site's
 * Content-Security-Policy. The third is the one an owner cannot diagnose by
 * looking at their own page: the tag IS in the HTML, it simply never executes.
 *
 * Read from the site's own response, because that needs no cooperation from a
 * page that is, by hypothesis, refusing to run our code. Both directives are
 * asked, because they fail differently: `script-src` decides whether the tag
 * LOADS, `connect-src` whether it can REPORT. A policy that refuses the script
 * never reaches the second question.
 *
 * `unavailable` is a first-class answer: a site that is down, slow, or refusing
 * us is a site we could not check, and saying "blocked" there would be
 * inventing a diagnosis.
 *
 * ## This function fetches a URL a customer chose, so read this before editing
 *
 * The first version guarded with `isBlockedHostname` and reasoned that half a
 * guard beat none. That was wrong in a way worth recording: `normalizeSiteUrl`
 * (`lib/site-url.ts:31`) already calls exactly that check at the WRITE
 * boundary, so re-calling it here could not reject anything already stored —
 * it was a no-op wearing a security comment. A review reached loopback three
 * ways against the real function, and the cleanest needed no redirect and no
 * trickery: `localtest.me` is a public name with an A record of `127.0.0.1`,
 * so the hostname check passes and the connection lands on the loopback of
 * whatever host this runs on.
 *
 * So the guard here is `navigationVerdict`, which RESOLVES the name and judges
 * every address it answers with — and it is applied to **every hop**, because
 * `redirect: 'follow'` hands the whole check to the attacker: a public entry
 * URL that 302s to `http://127.0.0.1/` was reached in the same review. `fetch`
 * has no per-redirect hook, so redirects are followed manually.
 *
 * Residual, and not fixable here: `navigationVerdict` resolves, then undici
 * resolves again at connect time, so a name that answers differently between
 * the two calls still rebinds. Closing that needs a pinned-IP dispatcher and
 * belongs with the guard, not with this caller.
 */

export type CspInstallCheck =
  /** Not asked: the workspace is not stuck yet, named no site, or was throttled. */
  | { status: 'skipped' }
  | { status: 'allowed' }
  | { status: 'blocked'; origin: string; directives: string[]; fix: string; snippet: string }
  | { status: 'unavailable'; note: string };

/** How long a verdict is reused. A CSP is a deploy-time fact, not a live one. */
const TTL_MS = 10 * 60 * 1000;
/**
 * Bounded read, enforced while STREAMING rather than after. `res.text()` then
 * `.slice()` buffers the whole body first: undici transparently gunzips, so a
 * 1MB gzip bomb measured a 3.7GB RSS spike and an OOM kill on a 1GB function.
 */
const MAX_BODY = 64 * 1024;
/**
 * CVL-219. A `<meta http-equiv>` CSP is only honoured in `<head>`, so the scan
 * stops at `</head>` — the semantic bound, not a byte count.
 *
 * The byte cap it replaces was 16KB, chosen because the old regex was O(n²).
 * That hid any policy behind a large head, and Next's critical-CSS inlining,
 * Shopify themes and `__NEXT_DATA__` routinely exceed it. Widening the number
 * alone would have traded a missed policy for a synchronous stall on the
 * customer's page, so the regex was made linear instead and the window follows
 * the markup.
 *
 * The ceiling remains as a backstop for a page with no `</head>` at all, where
 * "the head" is otherwise the whole document.
 */
const MAX_META_SCAN = 512 * 1024;
const TIMEOUT_MS = 5_000;
/**
 * A `<script src=...>` pointing at us. Bounded so it stays linear on an
 * attacker-shaped page, and paired with an origin check by the caller: this
 * says "there is a script tag", the origin check says "it is ours", and
 * neither alone is evidence the tag is installed.
 */
const SCRIPT_TAG = /<script[^>]{0,400}?src\s*=/i;
const MAX_REDIRECTS = 3;
/** Probes per workspace per minute. The wizard polls every 5s while stuck. */
const PROBE_LIMIT_PER_MIN = 2;
/** Cap the verdict cache so a rotating site_url cannot grow it without bound. */
const MAX_CACHE_ENTRIES = 500;

/**
 * Keyed on the FULL url, not its origin. Origin-only served one workspace's
 * verdict to another whose `site_url` had a different path — `normalizeSiteUrl`
 * preserves the pathname — which meant one tenant could inject a false
 * "blocked" diagnosis into another tenant's dashboard. A wrong answer about
 * someone else's site is exactly what this module exists not to do.
 *
 * Values are PROMISES, so concurrent callers share one outbound request
 * instead of each starting their own.
 */
const cache = new Map<string, { at: number; verdict: Promise<CspInstallCheck> }>();

let lookupForTesting: AddressLookup | undefined;
let fetchForTesting: typeof fetch | undefined;
/** Test seam: tests answer for the customer's site; production always connects through pinnedFetch. */
export function setSiteFetchForTesting(f: typeof fetch | null): void {
  fetchForTesting = f ?? undefined;
}
/** CVL-400: every outbound read of a customer's site — the socket judges the address it connects to (SEC-03). */
export const siteFetch = ((input: string | URL, init?: RequestInit) =>
  (fetchForTesting ?? (pinnedFetch as typeof fetch))(input, init)) as typeof fetch;
/** Test seam, same shape as setCaptureSignerForTesting. */
export function setSiteLookupForTesting(lookup: AddressLookup | null): void {
  lookupForTesting = lookup ?? undefined;
}
export function resetCspInstallCacheForTesting(): void {
  cache.clear();
}

/**
 * What the customer is told, and the text they can actually paste.
 *
 * Three things review found wrong with the first version, all of them in the
 * copy rather than the detection:
 *
 *  - It named `script-src` even when `script-src-elem` was the directive doing
 *    the blocking. `script-src-elem` overrides `script-src` for a `<script
 *    src>`, so that advice sends someone to edit a line that changes nothing.
 *    The directive that actually decided is named now.
 *  - "Paste-ready" was a prose sentence with no pasteable fragment in it.
 *  - It stated the block flat, without saying what we looked at. We read ONE
 *    page and one policy; the voice law says the limit goes in the same breath
 *    as the finding.
 *
 * Additive on purpose: it says to ADD our origin to what is already there,
 * never to replace a policy we can only see part of.
 */
export function cspFixSentence(
  origin: string,
  directives: string[],
  opts: { strictDynamic?: boolean; sawTag?: boolean } = {},
): string {
  const list = directives.join(' and ');
  const looked = opts.sawTag
    ? 'We found our tag on your home page and read the security policy it sends.'
    : 'We read the security policy your home page sends. We could not confirm the tag is on that page, so check it is pasted as well.';
  if (opts.strictDynamic) {
    // Adding an origin to a `'strict-dynamic'` policy does nothing at all —
    // host sources are ignored. Saying "add our origin" here would be a fix
    // that cannot work.
    return (
      `Your site's security policy is blocking us. It uses 'strict-dynamic', which ignores ` +
      `any address you add — our tag needs the same nonce or hash your other scripts use. ` +
      `Whoever set up your Content-Security-Policy will know what that means. ${looked}`
    );
  }
  return (
    `Your site's security policy is blocking us. Add ${origin} to ${list} in your ` +
    `Content-Security-Policy, alongside whatever is already listed there — do not replace the rest. ` +
    `If you did not set that up, send this to whoever built the site. ${looked}`
  );
}

/**
 * What goes on the clipboard.
 *
 * It used to be `script-src ... https://convertlyft.example;` — a TEMPLATE with a
 * literal `...` in it, behind a button labelled "Copy the policy lines" and a
 * line saying "paste this into your Content-Security-Policy". Both readings of
 * that instruction fail, and one of them breaks the customer's site:
 *
 *  - Appended, the policy now has two `script-src` directives. Browsers keep
 *    the first, so the pasted line does nothing and we go on telling them they
 *    are blocked.
 *  - Substituted for their existing line, `...` is not a valid source
 *    expression and is dropped — leaving `script-src https://convertlyft.example`
 *    and blocking every script the site actually needs. Strictly worse than
 *    the problem we reported.
 *
 * So the clipboard carries the ORIGIN and nothing else. It is the one string
 * that is true, safe in both readings, and needs no interpretation — the copy
 * around it says which directives to add it to.
 */
export function cspFixSnippet(origin: string, _directives: string[]): string {
  return origin;
}

/**
 * Every enforced CSP the page carries: the response header, plus any `<head>`
 * meta policy. Both apply and the browser takes the intersection, so they are
 * joined with a comma — which is exactly how repeated headers arrive, and
 * `cspDecide` already treats a comma-joined value as several policies that must
 * all admit us.
 *
 * The `content` attribute is read with a BACKREFERENCE to whichever quote
 * opened it. The first version used `["']([^"']*)["']`, which stops at the
 * first apostrophe — and every real CSP contains `'self'`. A meta policy
 * reading `content="default-src 'self'; script-src 'self' https://convertlyft.example"`
 * parsed as `default-src ` and was judged an empty source list, i.e. blocking
 * everything. That told a site whose policy NAMES us that it was blocking us,
 * and meta is how a site that cannot set response headers ships CSP at all —
 * which is most of this product's audience.
 */
/**
 * The `<head>`, with everything that LOOKS like markup but is not stripped out.
 *
 * CVL-219: the scan had no tokenizer, so any `<meta http-equiv=…>`-shaped text
 * anywhere in the window counted — including a commented-out policy, one quoted
 * inside a `<script>` string, and one inside `<noscript>`/`<textarea>`/
 * `<template>`. A site that TRIED a CSP and commented it out was told its live
 * policy refuses us, which is the damaging direction on the exact audience that
 * cannot check us.
 *
 * Not a full parser, and it does not need to be: everything removed here is
 * something a browser will not apply, so removing it can only ever make us
 * report LESS blocked, never more.
 */
function scannableHead(html: string): string {
  const window = html.slice(0, MAX_META_SCAN);
  const end = window.search(/<\/head\s*>/i);
  return (end === -1 ? window : window.slice(0, end))
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, ' ')
    .replace(/<noscript\b[\s\S]*?(?:<\/noscript\s*>|$)/gi, ' ')
    .replace(/<textarea\b[\s\S]*?(?:<\/textarea\s*>|$)/gi, ' ')
    .replace(/<template\b[\s\S]*?(?:<\/template\s*>|$)/gi, ' ');
}

export function readEnforcedCsp(headers: Headers, html: string): string | null {
  const policies: string[] = [];
  const header = headers.get('content-security-policy');
  if (header && header.trim()) policies.push(header.trim());
  // Report-Only is deliberately NOT consulted: it enforces nothing, so a policy
  // that only reports cannot be why the tag is not running.
  //
  // CVL-219: the tag is bounded by its own closing `>` rather than by a
  // character count. `{0,600}` silently skipped any policy longer than that —
  // and a realistic allowlist (GTM, GA, Facebook, Hotjar, Intercom, Segment,
  // Stripe, YouTube, jsDelivr, fonts) is around 780 characters, so the check
  // read `allowed` on precisely the sites most likely to be blocking us.
  //
  // `[^>]*` is linear and cannot backtrack across the delimiter, which is what
  // lets the window grow to the whole head without reintroducing the O(n²)
  // stall the old byte cap existed to prevent.
  // Scanned with indexOf rather than a regex, and that is a correctness choice
  // rather than a style one. Any `<meta[^>]*>` form is quadratic on a head with
  // [removed when published: a note that named a real site or a private business detail]
  // positions each scanning forward, measured at 16.5 SECONDS of frozen main
  // thread. indexOf advances past every tag it finds, so the scan is linear in
  // the head, and a head with no closing bracket exits on the first probe.
  const head = scannableHead(html);
  let at = 0;
  for (;;) {
    const start = head.indexOf('<meta', at);
    if (start === -1) break;
    const end = head.indexOf('>', start);
    if (end === -1) break;
    const tag = head.slice(start, end + 1);
    at = end + 1;
    if (!/http-equiv\s*=\s*(["'])content-security-policy\1/i.test(tag)) continue;
    const content = tag.match(/\bcontent\s*=\s*(["'])([\s\S]*?)\1/i)?.[2];
    if (content && content.trim()) policies.push(content.trim());
  }
  return policies.length ? policies.join(', ') : null;
}

/** Read at most `max` bytes, then stop pulling. */
export async function readBounded(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < max) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* the body is already gone; nothing to release */
    }
  }
  const joined = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    joined.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(joined).slice(0, max);
}

async function probe(
  url: URL,
  trackerOrigin: string,
  fetchImpl: typeof fetch,
): Promise<CspInstallCheck> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const verdict = await navigationVerdict(current.toString(), lookupForTesting);
    if (!verdict.allow) {
      return { status: 'unavailable', note: 'We could not reach your site to read its security policy.' };
    }
    let res: Response;
    try {
      res = await fetchImpl(current.toString(), {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'text/html' },
      });
    } catch {
      return { status: 'unavailable', note: 'We could not reach your site to read its security policy.' };
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) break;
      try {
        current = new URL(location, current);
      } catch {
        break;
      }
      continue;
    }
    if (!res.ok) {
      // The status is deliberately NOT echoed. Returned verbatim it made this
      // a port scanner and a status oracle for whatever the last hop reached.
      return {
        status: 'unavailable',
        note: 'Your site did not answer with a page we could read, so we could not check its security policy.',
      };
    }
    // The body is always read now, bounded. Round 2 skipped it whenever the
    // header was present, which was cheaper and cost the two things below: a
    // meta policy that ALSO applies, and any way to tell "pasted and blocked"
    // from "never pasted" — the exact confusion this ticket exists to remove.
    const html = await readBounded(res, MAX_BODY);
    const csp = readEnforcedCsp(res.headers, html);
    const pageOrigin = current.origin;
    // The TAG, not a mention of us. `html.includes(origin)` was true for a
    // footer link, or for the customer's own CSP naming us — and the fix
    // sentence then claimed we had found the tag installed, which the page
    // does not prove.
    const sawTag = SCRIPT_TAG.test(html) && html.includes(trackerOrigin);
    const script = cspDecide(csp, CSP_SCRIPT_CHAIN, trackerOrigin, pageOrigin);
    const connect = cspDecide(csp, CSP_CONNECT_CHAIN, trackerOrigin, pageOrigin);
    // Deduplicated: `default-src 'self'` is the commonest blocking policy there
    // is, and BOTH chains resolve to it — so the undeduped list read
    // ["default-src","default-src"] and the sentence said "add it to
    // default-src and default-src".
    const directives = [
      ...new Set([
        ...(script.allowed ? [] : [script.directive ?? 'script-src']),
        ...(connect.allowed ? [] : [connect.directive ?? 'connect-src']),
      ]),
    ];
    return directives.length
      ? {
          status: 'blocked',
          origin: trackerOrigin,
          directives,
          fix: cspFixSentence(trackerOrigin, directives, {
            // Only when the SCRIPT decision is the one blocking. On a
            // connect-src-only block `'strict-dynamic'` is meaningless, and
            // the advice contradicted the address shown underneath it.
            strictDynamic: script.strictDynamic && !script.allowed,
            sawTag,
          }),
          snippet: cspFixSnippet(trackerOrigin, directives),
        }
      : { status: 'allowed' };
  }
  return { status: 'unavailable', note: 'We could not reach your site to read its security policy.' };
}

export async function checkInstallCsp(
  siteUrl: string | null,
  trackerOrigin: string,
  fetchImpl: typeof fetch = siteFetch, // SEC-03: connect-time address check
  throttleKey?: string,
): Promise<CspInstallCheck> {
  if (!siteUrl) return { status: 'skipped' };

  let url: URL;
  try {
    url = new URL(siteUrl);
  } catch {
    return { status: 'unavailable', note: 'That site address is not one we can open.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { status: 'unavailable', note: 'That site address is not one we can open.' };
  }

  const key = `${url.toString()}|${trackerOrigin}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.verdict;

  // The wizard polls this route every 5s while a workspace is stuck, and a
  // stuck workspace stays stuck — without a ceiling the product is a request
  // amplifier pointed at whatever URL its owner typed.
  if (throttleKey && !rateLimit(`csp-probe|${throttleKey}`, PROBE_LIMIT_PER_MIN).ok) {
    return { status: 'skipped' };
  }

  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  const verdict = probe(url, trackerOrigin, fetchImpl);
  cache.set(key, { at: Date.now(), verdict });
  return verdict;
}
