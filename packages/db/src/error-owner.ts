/**
 * The one classifier — whose code is this error? (docs/design/errors-room-2026-09-25.md §3, §4)
 *
 * Saying that honestly is the Errors room's whole job. The code this replaces defaulted TO THE
 * OWNER — `in_app` was "starts with the page's origin", and any file that was not an ad host or a
 * scanner probe was "site" — and called 85 issues "your code" when 3 were. Sentry's answer to "we
 * cannot tell" is `return None` (sentry lang/javascript/processing.py:331-365). So is ours: rule 8
 * is a POSITIVE test on an exact host, and anything that reaches rule 9 is `unknown`.
 *
 * Ordered, first match wins (§4.2):
 *   1 ours · 2 extension · 3 in-app browser · 4 benign · 5 old browser · 6 network abort ·
 *   Q14 a 5xx on the owner's own domain · 7 platform/app path, then learned ·
 *   a link's dropped prefetch · 8 site host · a failed load on another host · 9 unknown
 *
 * PURE — no I/O, no driver. Run at ingest; the result is stored on the issue, and every reader reads
 * the stored column rather than re-deriving it (Q13, Q17). The lists live in dated files; changing
 * one means a new file and a new OWNER_RULES_VERSION, so history is never silently re-classified.
 */
import {
  CONVERTLYFT_DOMAIN,
  CVL_AD_BLOCKED,
  CVL_BENIGN_ERRORS,
  CVL_SCANNER,
  CVL_SCANNER_NOT,
  DYNAMIC_IMPORT_URL,
  IN_APP_BROWSER_SCHEMES,
  LEGACY_BROWSER_BELOW,
  MODERN_SYNTAX_ERRORS,
  NETWORK_ABORT_ERRORS,
  RELAY_ANONYMOUS_FRAMES,
  RELAY_EXTENSION_SOURCES,
  RELAY_EXTENSION_VALUES,
  SENTRY_JS_IGNORE_ERRORS,
  SENTRY_JS_IN_APP_BROWSER_ERRORS,
  TRACKER_IN_APP_BROWSER_ERRORS,
  UNCAUGHT_PREFIX,
} from './error-owner-lists-2026-09-29';
import { INJECTED_WALLET_VALUES, WALLET_GLOBALS } from './error-owner-lists-2026-10-18';
import { CONVERTLYFT_TAG_PATH } from './error-owner-lists-2026-10-21';
import { FORWARDED_BROWSER_ERRORS } from './error-owner-lists-2026-10-27';
import { IOS_APP_SCRIPT_ERRORS } from './error-owner-lists-2026-10-31';
import { PLATFORM_SIGNATURES, type PlatformSignature } from './error-platform-signatures-2026-09-29';
import { isBlockedHostname } from '../../operator/src/ssrf-hostname'; // the pure half: this module reaches the browser

export type ErrorKind = 'exception' | 'resource' | 'request';
export type ErrorOwner = 'yours' | 'apps' | 'platform' | 'unknown' | 'ours' | 'browser' | 'network';

/** Set aside: stored and visible with undo, never dropped at ingest (§4.1). */
export const SET_ASIDE_OWNERS: readonly ErrorOwner[] = ['ours', 'browser', 'network'];
export function isSetAside(owner: ErrorOwner): boolean {
  return SET_ASIDE_OWNERS.includes(owner);
}

/**
 * CVL-1048 (a): the owner the Errors room goes by for an error fingerprint, as SQL, so every reader decides the same
 * way: ingest's "this visit hit an error" and the past relabel (#2732, one statement per site day). `ws` and `fp` are
 * SQL expressions (a bind such as '$1', or a column). It is the stored issue's owner (issue_groups.owner, read on its
 * primary key); a merged issue's target's when that target still exists (the room shows it under the target); an
 * own visit's fingerprint, stored on its event as 'own:<fp>', is looked up as <fp>. NULL when there is no issue: the
 * caller decides (ingest takes the classifier's owner). Set aside or not stays SET_ASIDE_OWNERS, never named here.
 */
export function storedOwnerSql(ws: string, fp: string): string {
  return `(select coalesce(t.owner, g.owner) from issue_groups g
    left join issue_groups t on t.workspace_id = g.workspace_id and t.fingerprint = g.merged_into
    where g.workspace_id = ${ws}
      and g.fingerprint = case when left(${fp}, 4) = 'own:' then substr(${fp}, 5) else ${fp} end)`;
}

/** The date this module's rules last changed. Stored on every issue it places, so history is
 *  never silently re-classified (this file's own rule, restated at error-owner-lists-2026-09-29.ts:8
 *  and error-platform-signatures-2026-09-29.ts:17) — bumped 2026-09-30 for the link-prefetch rule,
 *  2026-10-05 for scanner probes made as requests and a Shopify theme served from Shopify's CDN, and
 *  2026-10-16 for a file on the site that failed to load waiting on a check before it is `yours`,
 *  and 2026-10-18 for wallet and extension scripts injected into the page (error-owner-lists-2026-10-18.ts), and
 *  2026-10-21 for every file the tag loads, and its uploads, being ours on convertlyft.example too (error-owner-lists-2026-10-21.ts),
 *  and 2026-10-27 for a browser API's refusal of the site's own call forwarded through our wrappers being the site's
 *  (error-owner-lists-2026-10-27.ts), and 2026-10-31 for a stack overflow in a script an iOS app puts in the page
 *  (error-owner-lists-2026-10-31.ts), and 2026-11-03 for a file on ANOTHER host that failed for one visitor waiting
 *  as rule 8's does (CVL-620, #1814: written as 2026-10-30, merged after 2026-10-31 shipped, so a new date). */
export const OWNER_RULES_VERSION = '2026-11-03';

export interface OwnerFrame { fn?: string; file?: string; line?: number; in_app?: boolean }

/** An owner's answer turned into a path signature (§4.6). Its type cannot say `yours`, and rule 7 drops one that does. */
export interface LearnedSignature { host: string; pathPrefix: string; outcome: 'apps' | 'platform' | 'browser' | 'network' }

export interface ErrorOwnerInput {
  kind: ErrorKind;
  /** From `siteHostsFor()`. May be empty — then nothing is `yours` by host. */
  siteHosts: readonly string[];
  type?: string | null;
  message?: string | null;
  /** Innermost first, as the tracker parses a stack. */
  frames?: readonly OwnerFrame[] | null;
  /** exception: `properties.source`; resource / request: the URL that failed. */
  url?: string | null;
  /** request only. */
  status?: number | null;
  browser?: string | null;
  browserVersion?: string | null;
  /** The tracker's `os` ('ios', 'android', …). */
  os?: string | null;
  /** The tracker's hint (tracker.ts:2643-2686). Accepted, never decisive: the rules re-read the message. */
  browserArtifact?: string | null;
  /** resource only: the failing element's tag ('img', 'script', 'link', … — tracker.ts ~2965). */
  tag?: string | null;
  signatures?: readonly LearnedSignature[];
}

export interface ErrorOwnerResult { owner: ErrorOwner; reason: string; rulesVersion: string }

// ------------------------------------------------------------------- hosts ---

/** The exact host of an http(s) URL — lower-case, no port. Anything else (extension, blob, `<anonymous>`, a bare path) is null. */
export function hostOf(url: string | null | undefined): string | null {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) return null;
  try {
    return new URL(url.trim()).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * CVL-620 (review of #1814, finding 2): a URL the sweep's file check may fetch — http(s), no credentials, a host the
 * guard does not refuse by its spelling alone (`isBlockedHostname`: loopback, private, link-local, `.internal`…). A
 * name that RESOLVES to a private address is only known at the fetch; that refusal is final at once there.
 */
export function fileCheckable(url: string | null | undefined): boolean {
  const host = hostOf(url);
  if (!host) return false;
  const u = new URL((url as string).trim());
  return u.username === '' && u.password === '' && !isBlockedHostname(host);
}

/** The owner's hosts: the apex and its `www.` — errors arrive from either. Nothing for a missing or unparseable site URL. */
export function siteHostsFor(siteUrl: string | null | undefined): string[] {
  const s = typeof siteUrl === 'string' ? siteUrl.trim() : '';
  if (!s) return [];
  const host = hostOf(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
  const apex = host?.startsWith('www.') ? host.slice(4) : host;
  return apex ? [apex, `www.${apex}`] : [];
}

/** Strips Chrome's "Uncaught " / "Uncaught (in promise) " prefix (UNCAUGHT_PREFIX). Exported for
 *  error-fingerprint.ts's fallback message hash, so a message carrying the prefix groups with the
 *  same message once it is dropped. */
export function stripUncaughtPrefix(message: string): string {
  return message.replace(UNCAUGHT_PREFIX, '');
}

const onDomain = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

/**
 * Hosts that serve MANY tenants' files from one name (final review, item 3). `cdn.shopify.com/s/files`
 * is every Shopify store's own theme, so one owner's "that's an app" there would relabel every other
 * store's code — `error-triage.ts` never learns a global signature on one of these. The one list;
 * `*.` entries match any subdomain on a dot boundary.
 */
const SHARED_CDN_HOSTS: readonly string[] = [
  'cdn.shopify.com', 'cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'ajax.googleapis.com',
  'fonts.googleapis.com', 'fonts.gstatic.com', 'storage.googleapis.com', '*.cloudfront.net', '*.amazonaws.com',
  'raw.githubusercontent.com', 'cdn.statically.io',
];
export const isSharedCdnHost = (host: string): boolean =>
  SHARED_CDN_HOSTS.some((h) => (h.startsWith('*.') ? onDomain(host, h.slice(2)) : host === h));

/** A learned path prefix, on whole segments only (final review, item 3): `/s` takes `/s/files/x.js`, never `/static/x.js`. */
const underPrefix = (path: string, prefix: string): boolean =>
  path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`);

function at(url: string | null): { host: string; path: string } | null {
  const host = hostOf(url);
  return host ? { host, path: new URL((url as string).trim()).pathname } : null;
}

// ------------------------------------------------------------ the evidence ---

/** Bounds what a hostile payload can make the rules read. Real frames are capped at 30 by the tracker. */
const MAX_TEXT = 2048;
const MAX_FRAMES = 50;
const str = (v: unknown, max = MAX_TEXT): string => (typeof v === 'string' ? v.slice(0, max).trim() : '');

interface Facts {
  readonly kind: ErrorKind;
  readonly siteHosts: ReadonlySet<string>;
  /** With Chrome's "Uncaught …" prefix stripped, and the type it names lifted out (UNCAUGHT_PREFIX). */
  readonly type: string;
  readonly message: string;
  /** The message, and "Type: message" — the two forms the ported lists are written against. */
  readonly texts: readonly string[];
  /** Where it was thrown or what failed: the module a failed import names, else the top frame, else `url`. */
  readonly top: string | null;
  /**
   * Every location, in_app frames first. Rule 8 asks whether ANY is on the owner's host. A failed
   * dynamic import has one location, its module: its `url` is the page that asked, not what failed.
   */
  readonly locations: readonly string[];
  /** The frames' files in stack order, innermost first (rule 1's carve-out asks what is just below our frames). */
  readonly stack: readonly string[];
  readonly url: string | null;
  readonly status: number | null;
  /** resource only: the failing element's tag, lower-case. Empty when the event carried none. */
  readonly tag: string;
  readonly browser: string;
  readonly browserMajor: number | null;
  readonly os: string;
  readonly signatures: readonly LearnedSignature[];
}

const LEARNABLE: ReadonlySet<string> = new Set(['apps', 'platform', 'browser', 'network']);
function isLearned(s: unknown): s is LearnedSignature {
  if (!s || typeof s !== 'object') return false;
  const x = s as Record<string, unknown>;
  return typeof x.host === 'string' && x.host !== '' && typeof x.pathPrefix === 'string' && x.pathPrefix.startsWith('/')
    && typeof x.outcome === 'string' && LEARNABLE.has(x.outcome);
}

/**
 * Uncaught-prefix stripped, AND a leading "TypeName: " lifted off too — Chrome's real `onerror`
 * message is `"Uncaught TypeError: Failed to fetch dynamically imported module: <url>"`, never the
 * bare `Error.message` a structured exception object carries, and the anchored `DYNAMIC_IMPORT_URL`
 * patterns (`^Failed to fetch…$`) match neither prefix left in place. ONE function, used by BOTH
 * `facts()` and `topLocationFor` (fix round 2, controller ruling IMPORTANT 2) — `topLocationFor` used
 * to strip only the Uncaught prefix, so a prefixed dynamic-import failure fell back to the page url
 * instead of the module that actually failed (measured: `platform/platform_path` before, silently
 * `unknown/no_match` after — and the same wrong location for a learned signature in `error-triage.ts`).
 */
function stripPrefixAndLiftType(raw: string): { type: string; message: string } {
  const prefix = UNCAUGHT_PREFIX.exec(raw)?.[0] ?? '';
  const named = prefix ? /^([A-Za-z_$][\w$]*): ([\s\S]*)$/.exec(raw.slice(prefix.length)) : null;
  return { type: named ? named[1]! : '', message: named ? named[2]!.trim() : raw.slice(prefix.length) };
}

/**
 * The one location a decision is made from: a failed dynamic import's own module (an anchored regex,
 * so it needs `stripPrefixAndLiftType`'s normalisation first), else the innermost non-anonymous frame,
 * else the `url` that failed. EXPORTED so nothing outside this module ever re-derives "top" its own
 * way and drifts from what actually decided the classification — `error-triage.ts`'s `answer` route
 * reads this exact function to know where a learned signature is taught FROM (fix round 1, controller
 * ruling f), instead of a simplified `frames[0].file ?? url` that skipped the moduleUrl case.
 */
export function topLocationFor(input: {
  message?: string | null;
  frames?: readonly OwnerFrame[] | null;
  url?: string | null;
}): string | null {
  const { message } = stripPrefixAndLiftType(str(input.message));
  const frameFiles = (Array.isArray(input.frames) ? input.frames.slice(0, MAX_FRAMES) : [])
    .filter((fr): fr is OwnerFrame => !!fr && typeof fr === 'object')
    .map((fr) => str(fr.file))
    .filter((file) => file !== '' && !RELAY_ANONYMOUS_FRAMES.includes(file));
  const url = str(input.url) || null;
  let moduleUrl: string | null = null;
  for (const re of DYNAMIC_IMPORT_URL) moduleUrl ??= re.exec(message)?.[1] ?? null;
  return moduleUrl ?? frameFiles[0] ?? url;
}

function facts(input: ErrorOwnerInput): Facts {
  const i = (input ?? {}) as unknown as Record<string, unknown>;
  const kind: ErrorKind = i.kind === 'resource' || i.kind === 'request' ? i.kind : 'exception';
  const hosts = Array.isArray(i.siteHosts) ? i.siteHosts.filter((h): h is string => typeof h === 'string') : [];
  const raw = str(i.message);
  const lifted = stripPrefixAndLiftType(raw);
  const type = lifted.type || str(i.type);
  const message = lifted.message;
  const frames = (Array.isArray(i.frames) ? i.frames.slice(0, MAX_FRAMES) : [])
    .filter((fr): fr is Record<string, unknown> => !!fr && typeof fr === 'object')
    .map((fr) => ({ file: str(fr.file), inApp: fr.in_app === true }))
    .filter((fr) => fr.file && !RELAY_ANONYMOUS_FRAMES.includes(fr.file));
  const url = str(i.url) || null;
  let moduleUrl: string | null = null;
  for (const re of DYNAMIC_IMPORT_URL) moduleUrl ??= re.exec(message)?.[1] ?? null;
  const status = Number(i.status);
  const major = Number.parseInt(str(i.browserVersion, 32), 10);
  return {
    kind,
    siteHosts: new Set(hosts.map((h) => h.toLowerCase())),
    type,
    message,
    texts: type ? [message, `${type}: ${message}`] : [message],
    top: topLocationFor({ message: raw, frames: i.frames as OwnerFrame[] | null | undefined, url }),
    locations: moduleUrl ? [moduleUrl] : [
      ...frames.filter((fr) => fr.inApp).map((fr) => fr.file),
      ...frames.filter((fr) => !fr.inApp).map((fr) => fr.file),
      ...(url ? [url] : []),
    ],
    stack: frames.map((fr) => fr.file),
    url,
    status: kind === 'request' && i.status != null && Number.isFinite(status) && status > 0 ? status : null,
    tag: str(i.tag, 32).toLowerCase(),
    browser: str(i.browser, 64).toLowerCase(),
    browserMajor: Number.isFinite(major) ? major : null,
    os: str(i.os, 32).toLowerCase(),
    signatures: (Array.isArray(i.signatures) ? i.signatures : []).filter(isLearned).map((s) => ({ ...s, host: s.host.toLowerCase() })),
  };
}

const anyText = (patterns: readonly RegExp[], f: Facts): boolean => f.texts.some((t) => patterns.some((re) => re.test(t)));
const onSite = (f: Facts, url: string | null): boolean => {
  const host = hostOf(url);
  return host !== null && f.siteHosts.has(host);
};

// ------------------------------------------------------------------- rules ---

type Hit = readonly [ErrorOwner, string];
type Rule = (f: Facts) => Hit | null;

/**
 * 1 — the Convertlyft tag, its assets and its ingest. On convertlyft.example itself only the tag is
 * ours; the rest is that site's. One exception: the tag's fetch wrapper re-throws the browser's own
 * rejection untouched ("observe ONLY", tracker.ts), yet Safari keeps the wrapper in the stack
 * (corpus row e02). A bare network abort with our wrapper on top is the network's — rule 6 takes it.
 */
function ours(f: Facts): Hit | null {
  const loc = at(f.top);
  if (!loc || !onDomain(loc.host, CONVERTLYFT_DOMAIN)) return null;
  if (f.siteHosts.has(loc.host) && !CONVERTLYFT_TAG_PATH.test(loc.path)) return null;
  if (f.kind === 'exception' && anyText(NETWORK_ABORT_ERRORS, f)) return null;
  // 2026-10-27: our fetch/XHR/history wrapper on top of the browser's refusal of the SITE's call is the site's error —
  // only when the frame just below our frames is the site's own (review of #1672: on message text alone, our own bug
  // with the same browser message would have been filed as the site's).
  if (f.kind === 'exception' && anyText(FORWARDED_BROWSER_ERRORS, f) && siteCallsUs(f)) return null;
  return ['ours', 'ours'];
}

/** Rule 1's carve-out: the first frame below the top run of our (convertlyft.example) frames is on the site's own host. */
function siteCallsUs(f: Facts): boolean {
  const below = f.stack.find((file) => { const loc = at(file); return !loc || !onDomain(loc.host, CONVERTLYFT_DOMAIN); });
  return below !== undefined && f.stack.indexOf(below) > 0 && onSite(f, below);
}

/** A script file (not the page document) on one of the owner's hosts: the site's own code is in the stack. */
const SCRIPT_FILE = /\.(?:m?js|cjs|jsx|tsx?)$/i;
const siteScriptInStack = (f: Facts): boolean =>
  f.locations.some((l) => { const loc = at(l); return loc !== null && f.siteHosts.has(loc.host) && SCRIPT_FILE.test(loc.path); });

/**
 * 2 — an extension: relay's test, the top frame's scheme or host, or a message relay lists. 2026-10-18: a
 * wallet's injected script (INJECTED_WALLET_VALUES); and, when no script of the site's own is in the stack,
 * a wallet global named in the message or an extension frame anywhere in it.
 */
function extension(f: Facts): Hit | null {
  const top = f.top;
  const hit = (top !== null && RELAY_EXTENSION_SOURCES.some((re) => re.test(top))) || RELAY_EXTENSION_VALUES.some((re) => re.test(f.message))
    || INJECTED_WALLET_VALUES.some((re) => re.test(f.message))
    || (!siteScriptInStack(f)
      && (WALLET_GLOBALS.some((re) => re.test(f.message)) || f.locations.some((l) => RELAY_EXTENSION_SOURCES.some((re) => re.test(l)))));
  return hit ? ['browser', 'extension'] : null;
}

const IN_APP_BROWSER_ERRORS = [...SENTRY_JS_IN_APP_BROWSER_ERRORS, ...TRACKER_IN_APP_BROWSER_ERRORS];
/**
 * CVL-513: a stack overflow on Chrome on iOS or WebKit with no version (real Safari always sends Version/), every frame
 * on one of the site's hosts and none in a script file: a script the visitor's app put in the page
 * (error-owner-lists-2026-10-31.ts). Decided per event, and the owner is part of the fingerprint, so the same overflow on
 * any other browser still files `yours`, in its own group.
 * ponytail: the limit is wider than the page. "On the page" is any file on the site's hosts whose path does not end in a
 * JS extension, so the site's own inline script, and its scripts served without one (/ScriptResource.axd, /bundles/app,
 * /js/loader.php, Cloudflare's /cdn-cgi/.../jsch), overflowing on these browsers are set aside here too (pinned in
 * error-owner-ios-app-cvl513.test.ts). Requiring the event's page URL instead was measured on 11-01 and does not hold:
 * 55 of the 301 prod events name another page of the site, the document the app's script was put in before the site
 * navigated on its own. Telling the two apart needs the site's HTML.
 */
const iosAppScript = (f: Facts): boolean =>
  f.kind === 'exception' && f.os === 'ios' && (f.browser === 'chrome' || (f.browser === 'safari' && f.browserMajor === null))
  && anyText(IOS_APP_SCRIPT_ERRORS, f)
  && f.stack.length > 0 && f.stack.every((file) => onSite(f, file)) && !siteScriptInStack(f);

/** 3 — an in-app browser's injected script, or a native bridge it did not provide. */
function inAppBrowser(f: Facts): Hit | null {
  const top = f.top;
  const hit = (top !== null && IN_APP_BROWSER_SCHEMES.some((re) => re.test(top))) || anyText(IN_APP_BROWSER_ERRORS, f) || iosAppScript(f);
  return hit ? ['browser', 'in_app_browser'] : null;
}

const BENIGN_ERRORS = [...SENTRY_JS_IGNORE_ERRORS, ...CVL_BENIGN_ERRORS];
/**
 * Root files every site is asked for by browsers, extensions and ad checkers, never by the site's own
 * [removed when published: a note that named a real site or a private business detail]
 * GPP `dsrdelete.json`. At the root only, path alone, so `/blog/sellers.json` is still the site's.
 */
const PROBE_FILES = /^\/(?:app-)?ads\.txt$|^\/(?:sellers|dsrdelete)\.json$/i;
/**
 * 4 — notices no person experiences; and a scanner probing for a file this stack does not have, whether
 * it failed to load as a file or came back as a request. A request that got a 5xx is never a probe here:
 * Q14 says a 5xx on the owner's domain is always theirs, and it is tested after this rule.
 */
function benign(f: Facts): Hit | null {
  const u = f.url;
  const loc = at(u);
  const probe = u !== null && ((CVL_SCANNER.test(u) && !CVL_SCANNER_NOT.test(u)) || (loc !== null && PROBE_FILES.test(loc.path)));
  const scanner = probe && (f.kind === 'resource' || (f.kind === 'request' && (f.status === null || f.status < 500)));
  return scanner || anyText(BENIGN_ERRORS, f) ? ['browser', 'benign'] : null;
}

const BROWSER_FAMILY: Readonly<Record<string, string>> = { 'chrome mobile': 'chrome', 'mobile safari': 'safari', 'ie mobile': 'ie', 'opera mini': 'opera_mini' };
/** 5 — an old browser meeting syntax it predates. BOTH halves: the syntax alone, or the version alone, is not enough. */
function oldBrowser(f: Facts): Hit | null {
  if (f.type !== 'SyntaxError' || !MODERN_SYNTAX_ERRORS.some((re) => re.test(f.message)) || f.browserMajor === null) return null;
  const family = Object.hasOwn(BROWSER_FAMILY, f.browser) ? BROWSER_FAMILY[f.browser]! : f.browser;
  const below = Object.hasOwn(LEGACY_BROWSER_BELOW, family) ? LEGACY_BROWSER_BELOW[family]! : null;
  return below !== null && f.browserMajor < below ? ['browser', 'old_browser'] : null;
}

/** 6 — it never got an answer: an exact abort message, a request with no status, or an ad host's file that did not load. */
function networkAbort(f: Facts): Hit | null {
  const hit =
    f.kind === 'request' ? f.status === null
    : f.kind === 'resource' ? f.url !== null && CVL_AD_BLOCKED.test(f.url)
    : anyText(NETWORK_ABORT_ERRORS, f);
  return hit ? ['network', 'network_abort'] : null;
}

/**
 * Q14 — a 5xx on the owner's own domain is ALWAYS theirs ("always", decisions record Q14), so it is
 * tested ahead of the path signatures: a 502 from `/checkouts/` on their domain is still their
 * site failing people, whoever's server code it is.
 */
function site5xx(f: Facts): Hit | null {
  return f.kind === 'request' && f.status !== null && f.status >= 500 && onSite(f, f.url) ? ['yours', 'site_5xx'] : null;
}

const signed = (s: PlatformSignature, host: string, path: string): boolean =>
  (s.host === undefined || (s.host.startsWith('.') ? onDomain(host, s.host.slice(1)) : host === s.host))
  && (s.path === undefined || path.includes(s.path));
/** 7 — a registered platform or app path (error-platform-signatures-2026-09-29.ts). */
function platformPath(f: Facts): Hit | null {
  const loc = at(f.top);
  const sig = loc && PLATFORM_SIGNATURES.find((s) => signed(s, loc.host, loc.path));
  return sig ? [sig.outcome, sig.outcome === 'platform' ? 'platform_path' : 'app_path'] : null;
}

/**
 * 7, after the registry — an owner's earlier answer for this exact host and path prefix (whole segments).
 *
 * READ-TIME GUARD (fix round 1, controller ruling): a signature is GLOBAL and is read by every
 * [removed when published: a note that named a real site or a private business detail]
 * never takes a learned signature, whatever the signature says — rule 8 (site_host) is the honest
 * answer for a workspace's own code, and it must never be overridden by a signature that names that
 * same host, whether that signature was taught honestly (another Convertlyft customer happens to be
 * hosted at that host) or planted on purpose. Belt-and-braces alongside the write-time guards in
 * `error-triage.ts`'s `learnSignature`, which refuse to WRITE such a signature in the first place.
 */
function learnedSignature(f: Facts): Hit | null {
  const loc = at(f.top);
  if (!loc || f.siteHosts.has(loc.host)) return null;
  const sig = f.signatures.find((s) => s.host === loc.host && underPrefix(loc.path, s.pathPrefix));
  return sig ? [sig.outcome, 'learned_signature'] : null;
}

/** Static-asset extensions a `<link>` still means today (stylesheet, font, icon, manifest) — path only, so a query string or hash never hides one. */
const LINK_ASSET_EXTENSIONS = /\.(css|js|mjs|cjs|woff2?|ttf|otf|eot|png|jpe?g|gif|webp|avif|svg|ico|json|xml|webmanifest)$/i;

/**
 * A link's dropped prefetch, ahead of rule 8 so it can never be `yours` — a `<link>` resource
 * failure whose URL names a PAGE, not a stylesheet/font/icon: Shopify's speculation-rules
 * [removed when published: a note that named a real site or a private business detail]
 * events, all `yours/site_host` before this). A visitor's browser choosing not to finish a
 * prefetch is not the owner's code. Host is irrelevant on purpose: the same dropped hint on a
 * third-party host is not an error in that site's code either.
 */
function linkPrefetch(f: Facts): Hit | null {
  if (f.kind !== 'resource' || f.tag !== 'link') return null;
  const loc = at(f.url);
  return loc && !LINK_ASSET_EXTENSIONS.test(loc.path) ? ['network', 'link_prefetch'] : null;
}

/**
 * One Shopify store's theme assets on Shopify's CDN: `/s/files/<shop id>/t/<theme id>/assets/…`. The same
 * theme reaches people from the shop's own host as `/cdn/shop/t/<theme id>/assets/…` (rule 8 by host);
 * [removed when published: a note that named a real site or a private business detail]
 * shop-host path. Uploads (`/files/`) and app extensions (`/extensions/`, rule 7) do not match.
 */
const SHOPIFY_THEME_ASSET = /^\/s\/files\/\d+(?:\/\d+)*\/t\/\d+\/assets\//;
const isShopifyTheme = (url: string): boolean => {
  const loc = at(url);
  return loc !== null && loc.host === 'cdn.shopify.com' && SHOPIFY_THEME_ASSET.test(loc.path);
};

/**
 * 8 — the positive test: some location on EXACTLY one of the owner's hosts. Never a prefix, never a default.
 * Then Q1 ("theme files are your code"): a location in a Shopify store's theme folder on Shopify's CDN,
 * only for a workspace whose site we know, like the host test. The shop id in the path is NOT checked —
 * nothing stores a workspace's — so another shop's theme file hot-linked onto this site would read as
 * yours too; the owner can still move it, and the room's own placement says why.
 */
function siteHost(f: Facts): Hit | null {
  if (f.locations.some((l) => onSite(f, l))) {
    // A file on the site that did not load for ONE visitor is not yet a broken file (2026-10-16):
    // a blocker, a bot dropping media or a lost connection fails it the same way. It waits as
    // `unknown` until the sweep fetches it (error-lifecycle-store.ts `checkUnconfirmedFiles`).
    return f.kind === 'resource' ? ['unknown', 'resource_unconfirmed'] : ['yours', 'site_host'];
  }
  return f.siteHosts.size > 0 && f.locations.some(isShopifyTheme) ? ['yours', 'shopify_theme'] : null;
}

/**
 * CVL-620 (2026-10-30) — a file on ANOTHER host that failed for one visitor waits as rule 8's does, after rule 8: of 251
 * failed loads Jev placed on their host (cdn.shopify.com → platform, Gorgias / Google Maps → apps), 225 answered 200
 * when fetched again — the visitor's connection, not the host's code. The sweep fetches it (error-lifecycle-store.ts
 * `checkUnconfirmedFiles`, behind public-host-only guards): loads → `network`, a 404/410 → `resource_missing`, no answer
 * after 5 tries → `resource_unanswered`. Only a URL the check may fetch waits (`fileCheckable`); any other would wait
 * forever out of Jev's reach (review of #1814, finding 2), so no rule places it.
 */
function otherHostFile(f: Facts): Hit | null {
  return f.kind === 'resource' && f.locations.some(fileCheckable) ? ['unknown', 'resource_unconfirmed'] : null;
}

const RULES: readonly Rule[] = [
  ours, // 1
  extension, // 2
  inAppBrowser, // 3
  benign, // 4
  oldBrowser, // 5
  networkAbort, // 6
  site5xx, // Q14
  platformPath, // 7
  learnedSignature, // 7
  linkPrefetch, // a link's dropped prefetch, before rule 8
  siteHost, // 8
  otherHostFile, // a failed load on another host, after 8
];

export function classifyErrorOwner(input: ErrorOwnerInput): ErrorOwnerResult {
  const f = facts(input);
  for (const rule of RULES) {
    const hit = rule(f);
    if (hit) return { owner: hit[0], reason: hit[1], rulesVersion: OWNER_RULES_VERSION };
  }
  return { owner: 'unknown', reason: 'no_match', rulesVersion: OWNER_RULES_VERSION }; // 9
}
