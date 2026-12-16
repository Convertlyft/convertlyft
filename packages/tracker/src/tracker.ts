/**
 * Convertlyft client-side tracker — autocapture + error + attribution edition.
 *
 * Framework-free, dependency-free, single IIFE (dist/tracker.js, must stay
 * <15KB gzipped — the budget tracker.test.ts enforces; raised from 9KB with
 * CVL-51's data-capture expansion) served at /tracker.js. One tag captures
 * what GA4 Enhanced Measurement + PostHog autocapture + a Sentry-style error
 * feed capture, at a fraction of the weight:
 *
 *   pageview     — load + SPA route change (history/hashchange/bfcache), UTM +
 *                  ad click-ids + device/screen/referrer + FIRST-TOUCH attribution
 *   autocapture  — clicks + input changes (choice, never value); element chain;
 *                  outbound/download flags; click heatmap coords
 *   rageclick    — 3 clicks / 30px / 1s, 4 in a text field (suppresses the duplicate autocapture)
 *   dead_click   — interactive click with no DOM/scroll/selection/nav response
 *   form_start / form_submit — abandonment funnel; metadata only, never values
 *   scroll       — depth milestones 25/50/75/90% (per route)
 *   pageleave    — engagement time + max scroll (per route, bfcache-safe)
 *   web_vitals   — LCP, CLS, INP, FCP, TTFB (flushed once on leave)
 *   exception    — window error + unhandledrejection, truncated stack,
 *                  deduped + per-page capped, with a breadcrumb ring
 *   site_search  — search term from the landing query
 *
 * Install:  <script src="https://convertlyft.example/tracker.js" data-workspace-key="pk_..." defer></script>
 * Opt-outs: data-autocapture / data-web-vitals / data-pageleave / data-errors="false";
 *           data-cvl-no-capture (skip subtree); data-cvl-mask (mask element text);
 *           data-release="v1.2.3" (tag exceptions).
 *
 * Contract with POST /api/ingest: event_key, visitor_id, workspace_key,
 * occurred_at (ISO8601), properties, event_id (UUID). The tracker NEVER throws
 * in the host page.
 *
 * Delivery: sendBeacon, else fetch with up to 5 attempts per event — capped
 * exponential backoff (30s ceiling), honoring Retry-After on a 429 — retrying
 * ONLY network failure / 429 / 5xx. Every other 4xx is terminal and dropped.
 * A retryable that exhausts its attempts parks in a persistent localStorage
 * queue and is replayed on the next load; scheduled retries are persisted on
 * pagehide, so a closed tab loses nothing. The event_id rides along unchanged,
 * so ingest dedup makes every retry and replay idempotent.
 */

// Shared with /api/ingest (S5): one denylist, two enforcement points.
// esbuild bundles just these pure modules — no server code reaches the browser.
import { AD_CLICK_ID_KEYS, CLICK_ID_KEYS, UTM_KEYS, classifyChannel } from './channel';
/** Landing query keys the server labels from (channel-rules LANDING_PARAM_KEYS): UTMs, click ids, srsltid. */
const LANDING_KEYS = [...UTM_KEYS, ...CLICK_ID_KEYS, 'srsltid'] as const;
import { DID_KEY, watchList } from './swap-plan';
import { startHeatmapLane, startReplayLane } from './lanes';
import type { spot as Spot } from './el-hash';
import type { ConfigStore } from './site-config';
import { UA_DENYLIST_RE } from '../../db/src/ua-denylist';
import { BOT_SIGNALS } from '../../db/src/bot-signals';
// Shared ingest caps (CVL-51 S8): the client pre-checks caller-supplied
// track() props against the SAME limits the server enforces, so a developer
// gets a console.warn instead of a silent server reject.
import { PROPERTIES_MAX_BYTES, PROPERTIES_MAX_KEYS } from '../../db/src/ingest-caps';

interface IngestPayload {
  event_key: string;
  visitor_id: string;
  workspace_key: string;
  occurred_at: string;
  properties: Record<string, unknown>;
  event_id: string;
  email?: string;
  external_id?: string;
  traits?: Record<string, unknown>;
  /** Errors room Task 5: the owner's "Mark this device as mine" token (./device-mark.ts). Absent when unmarked. */
  device_mark?: string;
}

/** Identity fields riding top-level on the ingest payload (never in properties). */
interface SendIdentity {
  email?: string;
  external_id?: string;
  traits?: Record<string, unknown>;
}

interface ConvertlyftApi {
  track: (eventKey: string, properties?: Record<string, unknown>) => void;
  identify: (id: string, traits?: Record<string, unknown>) => void;
  captureException: (err: unknown, opts?: { level?: string }) => void;
  captureMessage: (message: string, level?: string) => void;
}

interface TrackerWindow extends Window {
  convertlyft?: ConvertlyftApi;
}

const VISITOR_COOKIE = 'cvl_visitor';
// CVL-357: the serve route (apps/web/app/api/public/tracker) replaces this
// literal with the workspace's JSON-stringified tracker_config when the
// snippet loads /tracker.js?k=<public_key>. Bare /tracker.js leaves it as
// the sentinel, which parses to null — attribute-only behaviour, exactly
// the tag before this existed. A STRING literal on purpose: a comment
// placeholder would not survive minification.
const BAKED_CONFIG_RAW = '__CVL_CONFIG__';
const SESSION_COOKIE = 'cvl_sid';
const FIRST_TOUCH_COOKIE = 'cvl_ft';
const SESSION_MAX_IDLE_MS = 30 * 60 * 1000;
// CVL-351: absolute cap from MINT — a session ends at 24h however active.
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// THE KEY LISTS AND THE CHANNEL LADDER LIVE IN ./channel.ts — one definition,
// imported by this tag and by the boot artifact's swap engine. See that file's
// header for why a second copy would be a bug rather than a duplication.
const SEARCH_KEYS = ['q', 's', 'search', 'query', 'keyword'] as const;
// query params kept when scrubbing captured URLs/hrefs — everything else in the
// query string is dropped so tokens/emails/PII never leave the page.
const ALLOWED_PARAMS = new Set<string>([...UTM_KEYS, ...CLICK_ID_KEYS, ...SEARCH_KEYS]);
// S1: safe referrer params for referring_path extraction (exclude PII search terms)
const SAFE_REFERRER_PARAMS = new Set<string>([...UTM_KEYS, ...CLICK_ID_KEYS, 'hl', 'gl', 'start', 'page']);
const NO_CAPTURE_ATTR = 'data-cvl-no-capture';
const MASK_ATTR = 'data-cvl-mask';
// S3: strict allowlist for form field_types — only these TYPES (never values)
// are recorded as themselves; every other type collapses to 'other'.
const FIELD_TYPE_ALLOW = /^(email|tel|search)$/;
const FILE_EXT = /\.(pdf|zip|docx?|xlsx?|pptx?|csv|txt|dmg|pkg|exe|apk|mp3|mp4|mov|avi|rar|7z|gz|tar)$/i;
// S2 ecommerce autocapture (opt-in): whole-string (lowercased, trimmed)
// button-text → event bucket. Deliberately tight — a false positive on a
// live site is worse than a miss.
const ECOM_TEXT: Record<string, string> = {
  'add to cart': 'add_to_cart', 'add to bag': 'add_to_cart', 'add to basket': 'add_to_cart',
  checkout: 'checkout', 'proceed to checkout': 'checkout', 'go to checkout': 'checkout',
  'place order': 'purchase', 'complete purchase': 'purchase', 'buy now': 'purchase',
  'pay now': 'purchase', 'complete order': 'purchase',
};
const MAX_TEXT = 120;
// CVL-105: how much of a container's text the money scrape may look at. The
// price sits beside the button; a form's full textContent is host-page content
// of unbounded length, and the scrape regex is not linear in it.
const MONEY_SCAN = 4096;
const MAX_ERRORS_PER_PAGE = 15;
const DEAD_CLICK_MS = 2500;
// S2 (CVL-144): max non-interactive dead_clicks per route (companion to the
// element_view 50/route cap; both reset on SPA nav). Gates arming, not just
// emission — see armDead.
const NI_DEAD_CAP = 10;
// CVL-336 B5: a swipe is >= this much travel on either axis (under it is a
// tap, which is dead_click's business), and dead_swipe emissions are capped
// per route exactly as NI_DEAD_CAP caps non-interactive dead clicks.
const SWIPE_MIN_PX = 30;
const SWIPE_DEAD_CAP = 10;
const MAX_BREADCRUMBS = 50;
const MAX_STACK = 4096;
// BUG-44 (documented, unfixed): enqueue is a cross-tab read-modify-write on
// this shared key, so two tabs closing in the same instant can lose one tab's
// parked events. A per-tab key was tried and reverted — sweeping sibling keys
// on load deletes a LIVE tab's queue, a worse race than the one it fixed.
// Low severity: requires simultaneous multi-tab close during an outage.
const QUEUE_KEY = 'cvl_q';
// Sentinel visitor for `bot_filtered`. One row per workspace rather than one
// per crawler, and `bot_filtered` stays unmapped — so bots are countable
// without ever entering a funnel or a visitor count.
const BOT_VISITOR = 'bot';
const VIMEO_ORIGIN = 'https://player.vimeo.com';

import { BOOT_CONTRACT, BOOT_EVENT_TYPES, type BootEventType, type BootState } from './boot-contract';

(function main(): void {
  try {
    run();
  } catch {
    /* swallow — never break the host page */
  }
  // The body lives in a function, not in the try block: esbuild gives every function declared in a
  // block an unused Annex B `var` alias (~250 gz bytes of the tag).
  function run(): void {
    // SIZE SPLIT: when the boot artifact (src/boot.ts, served as /tracker.js)
    // loaded us, it holds the install script element, the baked config, and a
    // buffer of every event that fired before we arrived. Remove its shims
    // FIRST — this whole function is synchronous, so no event can slip
    // between shim removal and our own listener registration below.
    const bootState = (window as unknown as { __cvlB?: BootState }).__cvlB;
    // T4 (plan Q5): only a boot of this contract has its buffer replayed. A boot without `c` is the
    // pre-number shape = 1. `s` and `cfg` are read whatever the number (boot-contract.ts).
    const bootMatches = !!bootState && (bootState.c ?? 1) === BOOT_CONTRACT;
    if (bootState) {
      // Each pair is unpacked inside its own try: one malformed entry must not reach the outer
      // catch, which would end the whole tag before it registers a single listener.
      for (const pair of Array.isArray(bootState.h) ? bootState.h : []) {
        try { const [type, fn] = pair; removeEventListener(type, fn, true); } catch { /* gone */ }
      }
      bootState.h = [];
    }
    // BUG-42: Chrome prerenders fully execute page scripts before the user
    // ever activates the page — a prerender that is never activated still
    // sent a pageview and minted a session (Chromium-only inflation read as
    // an engine-traffic difference). Defer the whole wire-up to activation;
    // the buffered PerformanceObservers stay correct via the existing
    // activationStart adjustment (CVL-359).
    if ((document as Document & { prerendering?: boolean }).prerendering) {
      document.addEventListener('prerenderingchange', () => main(), { once: true });
      return;
    }
    const script =
      (bootState ? (bootState.s as HTMLScriptElement) : null) ??
      (document.currentScript as HTMLScriptElement | null) ??
      document.querySelector<HTMLScriptElement>('script[data-workspace-key]');
    if (!script) return;

    const workspaceKey = script.getAttribute('data-workspace-key') ?? '';
    if (!workspaceKey) return;

    // Double-install guard: a second copy of the tag (or SPA re-injection)
    // must not stack listeners/history wrappers and double every event. The
    // second initialization is a full no-op; the first instance stays live.
    // Only the tag's own API counts: an element with id="convertlyft" is also
    // window.convertlyft (named access) and must not stop the tag (CVL-935).
    // [removed when published: a note that named a real site or a private business detail]
    if (((window as TrackerWindow).convertlyft || 0 as { track?: unknown }).track) {
      try { console.warn('[convertlyft] tracker already installed — second install ignored'); } catch { /* no console */ }
      return;
    }

    // Bot/headless filter: drop client-side (navigator.webdriver + UA-Client-Hints
    // brands + a UA denylist) so crawler/automation traffic never pollutes the
    // funnel tables. Covers webdriver + the high-volume and JS-executing agents;
    // NOT the full posthog-js ~90-string list.
    //
    // A dropped load emits ONE `bot_filtered` event and nothing else, so
    // "bot traffic is absent, not zero" is a number the owner can see rather
    // than a claim they have to trust. It carries a sentinel visitor_id (no
    // cookie is ever minted for a bot) and rides a bare inline beacon —
    // send()/endpoint/visitorId are all still in TDZ at this point.
    try {
      const ua = navigator.userAgent || '';
      const nav = navigator as { webdriver?: boolean; userAgentData?: { brands?: Array<{ brand: string }> } };
      const brands = (nav.userAgentData?.brands || []).map((b) => b.brand).join(' ');
      const reason = nav.webdriver ? 'webdriver' : UA_DENYLIST_RE.test(ua + ' ' + brands) ? 'ua' : '';
      if (reason) {
        try {
          const ep = script.getAttribute('data-endpoint') ??
            new URL(script.src || location.href, location.href).origin + '/api/ingest';
          const body = JSON.stringify({
            event_key: 'bot_filtered',
            visitor_id: BOT_VISITOR,
            workspace_key: workspaceKey,
            occurred_at: new Date().toISOString(),
            properties: { path: here(), reason },
            event_id: uuid(),
          });
          if (typeof navigator.sendBeacon === 'function') {
            navigator.sendBeacon(ep, new Blob([body], { type: 'text/plain' }));
          }
        } catch {
          /* never break the host page to report a bot */
        }
        return;
      }
    } catch {
      /* keep tracking if UA is unreadable */
    }

    // CVL-357: baked config. ATTRIBUTE WINS, always — an explicit data-
    // attribute on the snippet overrides the baked value in both directions,
    // so every current install keeps working unchanged whatever an operator
    // bakes later.
    let baked: Record<string, unknown> | null = null;
    try {
      // SIZE SPLIT: the serve route bakes the BOOT artifact (it is what
      // /tracker.js?k= serves); this file is served statically, so its own
      // literal stays the sentinel and the boot passthrough wins.
      const rawCfg = (bootState && bootState.cfg) || BAKED_CONFIG_RAW;
      if (rawCfg.charAt(0) === '{') baked = JSON.parse(rawCfg) as Record<string, unknown>;
    } catch { /* malformed bake = no config, never a broken tag */ }
    // SWAPS (§10c): which event keys a swap rule asks about, so `send()` can
    // stamp them locally for a LATER page load to read before paint. Empty for
    // every workspace with no `did_event` rule, which is the normal case and
    // costs one array read.
    const swapWatch: readonly string[] = watchList(baked);

    const bakedBool = (key: string): boolean | null => {
      const v = baked ? baked[key] : undefined;
      return typeof v === 'boolean' ? v : null;
    };
    const opt = (name: string, cfgKey?: string): boolean => {
      const a = script.getAttribute(name);
      if (a !== null) return a !== 'false';
      const b = cfgKey ? bakedBool(cfgKey) : null;
      return b === null ? true : b;
    };
    const doAutocapture = opt('data-autocapture', 'autocapture');
    const doWebVitals = opt('data-web-vitals', 'web_vitals');
    const doPageleave = opt('data-pageleave', 'pageleave');
    const doErrors = opt('data-errors', 'errors');
    // CVL-51 S2: ecommerce autocapture is OPT-IN (default OFF) so it can never
    // false-positive on a live site the owner didn't configure.
    const ecomAttr = script.getAttribute('data-autocapture-ecommerce');
    const doEcommerce = ecomAttr !== null ? ecomAttr === 'true' : bakedBool('ecommerce') === true;
    // CVL-156 S10a: the pointer heatmap lives in a SEPARATE artifact (lanes.ts startHeatmapLane): off, the page
    // fetches nothing and this tag carries no capture code at all. QA-105: on by data-cvl-heatmap or, without it,
    // by the workspace's Settings switch.
    const release = script.getAttribute('data-release') || undefined;
    // CVL-350: opt-in dev-session exclusion (Plausible-style). OPT-IN is the
    // whole contract — an owner who never sets the attribute sees exactly
    // today's tag; with it, dev sessions on localhost/loopback/file: send
    // nothing at all and stop polluting workspace data.
    // CVL-357: path wildcards from baked config. skip_paths stops the tag on
    // matching routes entirely (the ignore-dev shape); mask_paths reports the
    // PATTERN instead of the concrete path, so a sensitive route's traffic
    // counts without its identifying segments ever leaving the page. '*'
    // matches any run of characters.
    const globToRe = (g: string): RegExp | null => {
      try {
        return new RegExp('^' + g.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      } catch { return null; }
    };
    const cfgPatterns = (key: string): Array<{ re: RegExp; raw: string }> => {
      const v = baked ? baked[key] : undefined;
      if (!Array.isArray(v)) return [];
      const out: Array<{ re: RegExp; raw: string }> = [];
      for (const raw of v.slice(0, 50)) {
        if (typeof raw !== 'string') continue;
        const re = globToRe(raw);
        if (re) out.push({ re, raw });
      }
      return out;
    };
    const skipPatterns = cfgPatterns('skip_paths');
    // CVL-462 D31: Pages to skip skips the PAGE, not the visit. Skip tests the pathname, before any '#'.
    const skipped = (p: string): boolean => skipPatterns.some((sp) => sp.re.test(p.split('#')[0]!));
    if (skipped(location.pathname)) {
      // Landed on a skipped page: send nothing and fetch nothing here. The first move to an allowed page starts the
      // whole tag, as a prerender's activation does; what happened on the skipped page is never replayed. The
      // fail-closed tag (skip_paths ['*']) never wakes.
      // ponytail: a 250 ms address check while on a skipped page (one regex test per tick, no history wrapping);
      // hook pushState/popstate instead if the tick ever shows up in a profile.
      if (bootState) bootState.q = [];
      // A tag taken off the page (its script element removed) stops checking.
      const t = setInterval(() => {
        if (!script.isConnected) clearInterval(t);
        else if (!skipped(location.pathname)) { clearInterval(t); main(); }
      }, 250);
      return;
    }
    const maskPatterns = cfgPatterns('mask_paths');
    // BUG-20: THE mask lookup — every producer (send(), first-touch, title,
    // both lanes) goes through this one function, so a pattern fix lands
    // everywhere at once. Identity when no patterns are configured.
    const maskPath = maskPatterns.length
      ? (p: string): string => {
          const hit = maskPatterns.find((mp) => mp.re.test(p));
          return hit ? hit.raw : p;
        }
      : undefined;

    // A page opened from disk is never a visit to the site, flag or not (CRO review 2026-11-03: saved copies and local
    // previews were counted as pages like /C:/site/index.html). localhost stays opt-in: some sites test there on purpose.
    if (location.protocol === 'file:') return;
    if (script.getAttribute('data-ignore-dev') === 'true') {
      const h = location.hostname;
      if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.endsWith('.localhost')) {
        return;
      }
    }
    const declaredConsent = script.getAttribute('data-cvl-consent') || undefined;
    // Cross-domain identity: comma-separated hosts to decorate outbound links to
    // (and adopt an incoming cvl_xid from), so one visitor persists across
    // separate registrable domains (GA4 _gl-style). Off unless configured.
    const linkDomains = (script.getAttribute('data-link-domains') || '')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

    const scriptOrigin = new URL(script.src || location.href, location.href).origin;
    const endpoint = script.getAttribute('data-endpoint') ?? scriptOrigin + '/api/ingest';
    // Credentialed CORS needs an exact-origin echo, which our ACAO:* ingest
    // cannot give — so only send cookies when ingest is same-origin as the page.
    const sameOrigin = new URL(endpoint, location.href).origin === location.origin;
    // Errors room Task 5: the owner's own device is recognised where that cookie cannot be. The boot
    // artifact stored it from the landing link (./device-mark.ts DEVICE_MARK_KEY); this only reads it
    // back. The key is a literal, not the import: the import cost a top-level var, and this artifact
    // had 25 bytes of its 17 KB gzip budget left. tracker.test.ts pins both sides to the same key.
    const deviceMark = mirrorGet('cvl_mark');

    function uuid(): string {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
      } catch {
        /* fall through */
      }
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = Math.floor(Math.random() * 16);
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });
    }

    // Registrable-domain cookie scope so visitor_id/session/first-touch persist
    // across subdomains (www -> app -> checkout). Naive eTLD+1 with a small
    // two-part-suffix guard; IPs/localhost stay host-only.
    const COOKIE_DOMAIN = (() => {
      try {
        const h = location.hostname;
        if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.indexOf('.') === -1) return '';
        const p = h.split('.');
        const last2 = p.slice(-2).join('.');
        const n = /^(co|com|org|net|gov|edu|ac)\.[a-z]{2}$/.test(last2) ? 3 : 2;
        // No leading dot: RFC 6265 ignores it and a bare registrable domain
        // already covers all subdomains (and happy-dom only honors the bare form).
        return p.slice(-n).join('.');
      } catch {
        return '';
      }
    })();

    function readCookie(name: string): string {
      const prefix = name + '=';
      // document.cookie THROWS in sandboxed iframes without allow-same-origin —
      // a real embed context. Swallow so identity/session fall back to memory
      // instead of the whole tracker dying at init.
      let jar = '';
      try { jar = document.cookie; } catch { return ''; }
      for (const part of jar.split(';')) {
        const cookie = part.trim();
        if (cookie.indexOf(prefix) === 0) return cookie.substring(prefix.length);
      }
      return '';
    }
    function setCookie(c: string): void {
      try { document.cookie = c; } catch { /* cookies blocked/sandboxed */ }
    }
    function writeCookie(name: string, value: string, maxAgeSec: number): void {
      const secure = location.protocol === 'https:' ? '; Secure' : '';
      // Set-and-verify: try the registrable-domain cookie first; if the
      // [removed when published: a note that named a real site or a private business detail]
      // *.vercel.app, where the eTLD+1 guess is a suffix), fall back to a
      // host-only cookie so identity persists instead of regenerating on
      // every page load.
      if (COOKIE_DOMAIN) {
        setCookie(`${name}=${value}; path=/; max-age=${maxAgeSec}; SameSite=Lax; Domain=${COOKIE_DOMAIN}${secure}`);
        if (readCookie(name) === value) return;
      }
      setCookie(`${name}=${value}; path=/; max-age=${maxAgeSec}; SameSite=Lax${secure}`);
    }

    // BUG-24: WebKit ITP caps script-written cookies at 7 days — 24 hours when
    // the landing URL carries the very click-ids this tag preserves — so the
    // 1-year identity contract was a week on the dominant mobile engine, and
    // first-touch re-snapshotted on the same cadence. localStorage is exempt:
    // mirror both, rehydrate the cookie from the mirror when it expires.
    function mirrorGet(k: string): string {
      try { return localStorage.getItem(k) || ''; } catch { return ''; }
    }
    function mirrorSet(k: string, v: string): void {
      try { localStorage.setItem(k, v); } catch { /* storage blocked */ }
    }
    function getVisitorId(): string {
      const existing = readCookie(VISITOR_COOKIE);
      if (existing) {
        mirrorSet('cvl_visitor_m', existing);
        return existing;
      }
      const mirrored = mirrorGet('cvl_visitor_m');
      if (mirrored) {
        writeCookie(VISITOR_COOKIE, mirrored, 31536000);
        return mirrored;
      }
      const id = uuid();
      writeCookie(VISITOR_COOKIE, id, 31536000);
      mirrorSet('cvl_visitor_m', id);
      return id;
    }
    // In-memory session mirror: when cookies are blocked/sandboxed the cookie
    // read comes back empty every call, which would mint a NEW session_id per
    // event (total churn). The mirror keeps one stable, idle-expiring session
    // for the page's lifetime in that case.
    let memSid = '';
    let memSidAt = 0;
    let memSidMint = 0;
    let sidRead = false;
    // The session's raw entry inputs (EPIC-attribution S2, Q5): the server labels the
    // channel from these, so they ride EVERY event — an exception that opens the session
    // is labelled too. sessionStorage per sid, with an in-memory copy when storage is blocked.
    type Entry = { sid: string; referrer: string; path: string; params: Record<string, string> };
    const ENTRY_KEY = 'cvl_entry';
    let entryMem: Entry | null = null;
    let landingSid = '';
    function saveEntry(sid: string, landing: boolean): void {
      const path = maskPath ? maskPath(here()) : here();
      const e: Entry = landing
        ? { sid, referrer: document.referrer ? scrubUrl(document.referrer).slice(0, 255) : '', path, params: paramsFrom(LANDING_KEYS) }
        : { sid, referrer: '', path, params: {} };
      if (landing) landingSid = sid;
      entryMem = e;
      try { sessionStorage.setItem(ENTRY_KEY, JSON.stringify(e)); } catch { /* storage blocked: memory only */ }
    }
    function sessionEntry(sid: string): Entry | null {
      if (entryMem && entryMem.sid === sid) return entryMem;
      try {
        const e = JSON.parse(sessionStorage.getItem(ENTRY_KEY) || 'null') as Entry | null;
        return e && e.sid === sid ? (entryMem = e) : null;
      } catch {
        return null;
      }
    }
    // CVL-351: 24h ABSOLUTE session cap (PostHog's sessionid model), enforced
    // at cookie read. Idle renewal alone lets a tab left open for a week count
    // as one session. Cookie format grew a third field — `sid.last.mint` —
    // and a legacy two-field cookie ADOPTS a mint on first read instead of
    // churning every visitor's session on deploy day.
    function getSessionId(): string {
      const now = Date.now();
      // EPIC-attribution S2: only the session minted by this page's first read
      // owns the landing inputs; one that rotates mid-page (30-min idle) is Direct.
      const firstRead = !sidRead;
      sidRead = true;
      const raw = readCookie(SESSION_COOKIE);
      const parts = raw.split('.');
      if (parts.length >= 2) {
        const hasMint = parts.length >= 3;
        const mint = hasMint ? parseInt(parts[parts.length - 1]!, 10) : now;
        const last = parseInt(parts[parts.length - (hasMint ? 2 : 1)]!, 10);
        const sid = parts.slice(0, parts.length - (hasMint ? 2 : 1)).join('.');
        if (
          sid && !Number.isNaN(last) && !Number.isNaN(mint) &&
          now - last < SESSION_MAX_IDLE_MS && now - mint < SESSION_MAX_AGE_MS
        ) {
          writeCookie(SESSION_COOKIE, `${sid}.${now}.${mint}`, 86400);
          memSid = sid; memSidAt = now; memSidMint = mint;
          return sid;
        }
      }
      // Cookie missing or blocked: reuse the in-memory session if still fresh.
      if (memSid && now - memSidAt < SESSION_MAX_IDLE_MS && now - memSidMint < SESSION_MAX_AGE_MS) {
        memSidAt = now;
        writeCookie(SESSION_COOKIE, `${memSid}.${now}.${memSidMint}`, 86400);
        return memSid;
      }
      const sid = uuid();
      memSid = sid; memSidAt = now; memSidMint = now;
      writeCookie(SESSION_COOKIE, `${sid}.${now}.${now}`, 86400);
      saveEntry(sid, firstRead);
      return sid;
    }

    function paramsFrom(keys: readonly string[]): Record<string, string> {
      const out: Record<string, string> = {};
      try {
        const p = new URLSearchParams(location.search);
        for (const k of keys) {
          const v = p.get(k);
          if (v) out[k] = v.slice(0, 255);
        }
      } catch {
        /* unparseable */
      }
      return out;
    }

    /** The two https contact hosts that put the identifier in the PATH. */
    const CONTACT_HOSTS: Record<string, string> = {
      'wa.me': 'whatsapp',
      'api.whatsapp.com': 'whatsapp',
      'm.me': 'messenger',
    };

    /** S1 (CVL-141, widened by CVL-305): the ONE answer for all five contact
     *  CTAs — the method name and the href as stored. Decided by parsed protocol
     *  and parsed host, never a regex on the raw attribute: a leading-whitespace
     *  ` tel:+…` href is a working link the browser honors so it must classify
     *  AND mask, and `notwa.me.evil.test` is not WhatsApp. tel/mailto/sms carry
     *  the identifier in the body and mask to the bare scheme; wa.me / m.me
     *  carry it in the path and mask to the bare origin. Returns null for
     *  everything else. */
    function contactTarget(raw: string | null | undefined): { method: string; masked: string } | null {
      if (!raw) return null;
      try {
        const u = new URL(String(raw).trim(), location.href);
        const p = u.protocol.toLowerCase();
        if (p === 'tel:' || p === 'mailto:' || p === 'sms:') return { method: p.slice(0, -1), masked: p };
        const host = u.host.toLowerCase();
        const m = CONTACT_HOSTS[host];
        if (m) return { method: m, masked: p + '//' + host };
      } catch {
        /* not a parseable URL */
      }
      return null;
    }

    /** Drop everything but allowlisted params from a URL's query (PII scrub). */
    function scrubUrl(raw: string): string {
      // Contact CTAs carry the identifier in the body or the path, not the
      // query — mask whole (CVL-141, CVL-305).
      const ct = contactTarget(raw);
      if (ct) return ct.masked;
      try {
        const u = new URL(raw, location.href);
        const kept: string[] = [];
        u.searchParams.forEach((v, k) => {
          if (ALLOWED_PARAMS.has(k)) kept.push(`${k}=${encodeURIComponent(v)}`);
        });
        u.search = kept.length ? '?' + kept.join('&') : '';
        u.hash = '';
        return u.href.slice(0, 512);
      } catch {
        return raw.split('?')[0]!.slice(0, 512);
      }
    }

    // first-touch: snapshot the acquisition channel once, persist 1yr.
    function firstTouch(): Record<string, string> {
      try {
        // BUG-24: cookie first, then the ITP-proof mirror — without it the
        // snapshot re-took weekly on iOS and "first touch" meant "latest
        // touch this week".
        const existing = readCookie(FIRST_TOUCH_COOKIE) || mirrorGet('cvl_ft_m');
        if (existing) return JSON.parse(decodeURIComponent(existing));
      } catch {
        /* corrupt cookie — re-snapshot */
      }
      const ft: Record<string, string> = {
        ...paramsFrom(UTM_KEYS),
        ...paramsFrom(CLICK_ID_KEYS),
        ft_referrer: document.referrer ? scrubUrl(document.referrer).slice(0, 255) : '', // BUG-31
        // BUG-20: the landing path persists a YEAR in a cookie and rides every
        // event nested under first_touch, where send()'s top-level rewrite
        // cannot reach — mask it at the snapshot.
        ft_landing: maskPath ? maskPath(here()) : here(),
      };
      try {
        const enc = encodeURIComponent(JSON.stringify(ft));
        writeCookie(FIRST_TOUCH_COOKIE, enc, 31536000);
        mirrorSet('cvl_ft_m', enc); // BUG-24
      } catch {
        /* quota/blocked */
      }
      return ft;
    }

    // CVL-355: the headless-bot bitmask, rybbit's signal set, computed once
    // per page from the shared contract module (packages/db/src/bot-signals —
    // the weights live THERE; the tag sends only the mask and ingest scores
    // it, so a client cannot claim a score its mask does not add up to).
    // Observability only: nothing here filters, bot_filtered keeps deciding.
    let botMask = -1;
    function botSignalsMask(): number {
      if (botMask >= 0) return botMask;
      let m = 0;
      try {
        const w = window as unknown as Record<string, unknown>;
        const nav = navigator as Navigator & { webdriver?: boolean; plugins?: { length: number } };
        if (
          nav.webdriver === true || w.__nightmare || w._phantom || w.callPhantom ||
          w.Cypress || w.__playwright || w.__pw_manual || w.__selenium_unwrapped
        ) m |= 1; // automation_global
        if (screen && (screen.width === 0 || screen.height === 0)) m |= 2; // zero_screen
        if (window.outerWidth === 0 || (window.outerWidth > 0 && window.outerWidth < window.innerWidth)) m |= 4; // outer_lt_inner
        const ua = navigator.userAgent || '';
        if (/Chrome\//.test(ua) && !w.chrome) m |= 8; // chrome_missing
        try {
          const canvas = document.createElement('canvas');
          const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
          if (gl) {
            const dbg = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null;
            const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
            if (/SwiftShader/i.test(renderer)) m |= 16; // swiftshader
          }
        } catch { /* no webgl = no signal */ }
        if (/Chrome\//.test(ua) && !/Mobi|Android/i.test(ua) && nav.plugins && nav.plugins.length === 0) m |= 32; // no_plugins
        if (!('globalThis' in w) && /(Chrome|Firefox)\/(7[1-9]|[89]\d|\d{3})/.test(ua)) m |= 64; // engine_mismatch (CVL-476): the property, never its value
        // Belt: only bits the contract knows can ever be set.
        m &= BOT_SIGNALS.reduce((acc, sig) => acc | sig.bit, 0);
      } catch {
        m = 0;
      }
      botMask = m;
      return m;
    }

    function deviceContext(): Record<string, unknown> {
      const ua = navigator.userAgent || '';
      const mobile = /Mobi|Android|iPhone|iPad|iPod/i.test(ua);
      // BUG-41: iPadOS 13+ defaults to a desktop Mac UA — only maxTouchPoints
      // separates an iPad from a Mac. /Maci/ is "Macintosh", never bare /Mac/:
      // every iPhone UA says "like Mac OS X" and has touch points, which made
      // iPhones tablets. Short prefix because tracker-main's gzip budget is tight.
      const iPadOS = /Maci/.test(ua) && (navigator.maxTouchPoints || 0) > 1;
      const tablet = iPadOS || /iPad/i.test(ua) || (/Android/.test(ua) && !/Mobi/.test(ua));
      let browser = 'other';
      // BUG-43: iOS ports carry CriOS/FxiOS/EdgiOS (no Chrome//Firefox/ token)
      // and used to classify as 'safari' with an empty version; in-app WebViews
      // (Instagram/Facebook) get their own bucket — they are where the
      // ios_autofill_callback artifact family originates.
      if (/EdgiOS\//.test(ua)) browser = 'edge';
      else if (/CriOS\//.test(ua)) browser = 'chrome';
      else if (/FxiOS\//.test(ua)) browser = 'firefox';
      else if (/Edg\//.test(ua)) browser = 'edge';
      else if (/OPR\/|Opera/.test(ua)) browser = 'opera';
      else if (/Chrome\//.test(ua)) browser = 'chrome';
      else if (/Firefox\//.test(ua)) browser = 'firefox';
      else if (/FBAN|FBAV|Instagram/.test(ua)) browser = 'ios_webview';
      else if (/Safari\//.test(ua)) browser = 'safari';
      let os = 'other';
      if (/Windows/.test(ua)) os = 'windows';
      else if (/Android/.test(ua)) os = 'android';
      else if (/iPhone|iPad|iPod/.test(ua) || iPadOS) os = 'ios';
      else if (/Mac OS X/.test(ua)) os = 'macos';
      else if (/Linux/.test(ua)) os = 'linux';
      const grab = (re: RegExp): string => { const m = ua.match(re); return m ? m[1]! : ''; };
      const browser_version = grab(
        browser === 'edge' ? /(?:Edg|EdgiOS)\/(\d+)/ :
        browser === 'opera' ? /OPR\/(\d+)/ :
        browser === 'chrome' ? /(?:Chrome|CriOS)\/(\d+)/ :
        browser === 'firefox' ? /(?:Firefox|FxiOS)\/(\d+)/ :
        browser === 'safari' ? /Version\/(\d+)/ : /$^/,
      );
      const os_version = (grab(
        os === 'windows' ? /Windows NT ([\d.]+)/ :
        os === 'android' ? /Android ([\d.]+)/ :
        os === 'ios' ? /OS (\d+[_.]\d+)/ :
        os === 'macos' ? /Mac OS X ([\d_.]+)/ : /$^/,
      ) || '').replace(/_/g, '.');
      // No visitor time zone: the first Intl.DateTimeFormat on a page costs 80–125 ms at 4x CPU
      // (measured 2026-10-14) and nothing read the property — reports use workspaces.timezone.
      return {
        browser, browser_version, os, os_version, device_type: tablet ? 'tablet' : mobile ? 'mobile' : 'desktop',
        screen_w: screen.width, screen_h: screen.height,
        viewport_w: window.innerWidth, viewport_h: window.innerHeight,
        language: navigator.language || '',
      };
    }

    // Adopt an incoming cross-domain id (cvl_xid) — but only defensively, to
    // prevent identity injection via a crafted link: cross-domain linking
    // must be configured and the referrer must be one of our declared link
    // domains. Two accepted formats, both forever: the legacy bare UUIDv4
    // (adopts visitor id only) and the v2 bundle (visitor + session +
    // first-touch, 120s TTL from mint) — mixed-version hops across sites on
    // different bundle versions must keep working. Expired/malformed bundles
    // are ignored (fresh local identity), never errored.
    const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const XID_TTL_MS = 120_000;
    const visitorId = (() => {
      try {
        if (linkDomains.length) {
          const xid = new URLSearchParams(location.search).get('cvl_xid');
          let refHost = '';
          try { refHost = new URL(document.referrer).host.toLowerCase(); } catch { /* no referrer */ }
          // BUG-33: an unsigned id may only FILL an absent identity, never
          // replace an existing one — a crafted link on a configured domain
          // could otherwise collapse returning visitors onto one chosen id.
          // Signing the bundle (server-side key) is the full fix; this is the
          // client-enforceable half.
          // The ITP mirror counts as existing identity — checking only the
          // cookie re-opened the exact BUG-24 scenario (cookie expired,
          // mirror alive) to identity injection.
          if (xid && linkDomains.includes(refHost) && !readCookie(VISITOR_COOKIE) && !mirrorGet('cvl_visitor_m')) {
            if (UUID_V4.test(xid)) {
              // Legacy hop: visitor identity only.
              writeCookie(VISITOR_COOKIE, xid, 31536000);
              return xid;
            }
            if (xid.slice(0, 3) === 'v2.') {
              const bundle = JSON.parse(atob(xid.slice(3).replace(/-/g, '+').replace(/_/g, '/'))) as {
                v?: string; s?: string; ft?: Record<string, string>; t?: number;
              };
              if (
                bundle && typeof bundle.v === 'string' && UUID_V4.test(bundle.v) &&
                typeof bundle.t === 'number' && Date.now() - bundle.t >= 0 && Date.now() - bundle.t <= XID_TTL_MS
              ) {
                writeCookie(VISITOR_COOKIE, bundle.v, 31536000);
                // Continue the source session instead of minting a new one.
                if (typeof bundle.s === 'string' && UUID_V4.test(bundle.s)) {
                  writeCookie(SESSION_COOKIE, `${bundle.s}.${Date.now()}.${Date.now()}`, 86400);
                }
                // First-touch write-once rule: only populate when absent.
                if (bundle.ft && typeof bundle.ft === 'object' && !readCookie(FIRST_TOUCH_COOKIE)) {
                  try {
                    writeCookie(FIRST_TOUCH_COOKIE, encodeURIComponent(JSON.stringify(bundle.ft)), 31536000);
                  } catch {
                    /* blocked */
                  }
                }
                return bundle.v;
              }
            }
          }
        }
      } catch {
        /* malformed hop — mint fresh */
      }
      return getVisitorId();
    })();
    // First-touch snapshot AFTER xid adoption so an adopted snapshot is read,
    // not shadowed by a freshly-minted local one.
    const FT = firstTouch();
    const breadcrumbs: Array<{ k: string; t: number; d?: string }> = [];
    function pushCrumb(k: string, d?: string): void {
      breadcrumbs.push(d ? { k, t: Date.now(), d } : { k, t: Date.now() });
      if (breadcrumbs.length > MAX_BREADCRUMBS) breadcrumbs.shift();
    }

    // Persistent offline queue: bodies that fail delivery are stored and
    // replayed on next load / when connectivity returns, so events are not
    // silently lost under sustained failure or offline.
    function enqueue(body: string): void {
      try {
        const q = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]') as string[];
        q.push(body);
        while (q.length > 100) q.shift();
        localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
      } catch {
        /* storage blocked/full */
      }
    }
    function flushQueue(): void {
      try {
        const raw = localStorage.getItem(QUEUE_KEY);
        if (!raw) return;
        // BUG-22: replay FIRST, remove after every body is handed to
        // fetchSend — deleting up front meant a crash mid-replay (or a page
        // dying without pagehide while the server was still failing) erased
        // the parked conversions the queue exists to protect. fetchSend's
        // failure path re-parks, and event_id dedup makes any duplicate
        // replay idempotent at ingest.
        const q = JSON.parse(raw) as string[];
        for (const b of q) fetchSend(b, 0);
        localStorage.removeItem(QUEUE_KEY);
      } catch {
        /* noop */
      }
    }

    // Retry policy (PRD-pinned): retry ONLY network failure / 429 (honoring
    // Retry-After) / 5xx, capped exponential backoff, max 5 attempts per
    // event; exhausted retryables park in the queue. ANY other 4xx is
    // terminal — dropped, never replayed. event_id lives inside `body`, so
    // every retry/replay carries the same id and ingest dedup makes it
    // idempotent. Scheduled retries are tracked so pagehide can persist them
    // (a setTimeout dies with the tab; the queue does not).
    const MAX_ATTEMPTS = 5;
    const pendingRetries = new Map<string, ReturnType<typeof setTimeout>>();
    function scheduleRetry(body: string, attempt: number, delayMs: number): void {
      const timer = setTimeout(() => {
        pendingRetries.delete(body);
        fetchSend(body, attempt);
      }, delayMs);
      pendingRetries.set(body, timer);
    }
    function persistPending(): void {
      try {
        pendingRetries.forEach((timer, body) => {
          clearTimeout(timer);
          enqueue(body);
        });
        pendingRetries.clear();
      } catch {
        /* swallow */
      }
    }
    function fetchSend(body: string, attempt: number): void {
      // CVL-350: ±50% jitter (factor in [0.5, 1.5)) on the exponential ladder,
      // capped AFTER jittering so the 30s ceiling is a real ceiling. A
      // deterministic ladder makes every tab in a 5xx blast radius retry in
      // the same second — a self-inflicted stampede against a server that is
      // already struggling. Retry-After stays unjittered: that delay is the
      // server's own instruction, not our guess.
      const backoff = Math.min(30_000, 1000 * Math.pow(2, attempt) * (0.5 + Math.random()));
      fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body,
        keepalive: true,
        credentials: sameOrigin ? 'include' : 'omit',
      })
        .then((res) => {
          if (res.ok) {
            // CVL-354: the kill-switch marker rides a 2xx so nothing retries.
            res.json().then((b: { disabled?: boolean } | null) => {
              if (b && b.disabled) ingestDisabled = true;
            }).catch(() => { /* body absent/unparseable = not disabled */ });
            return;
          }
          // CVL-780: read the answer, so its body's bytes leave the page's one 64 KiB keepalive budget at once (left
          // unread, Chromium frees them ~25-125 ms after the answer); the recorder's last upload and the leave beacons
          // share that budget.
          res.text().catch(() => { /* nothing to read */ });
          if (res.status === 429 || res.status >= 500) {
            if (attempt < MAX_ATTEMPTS - 1) {
              const wait = res.status === 429 ? parseInt(res.headers.get('retry-after') || '', 10) : NaN;
              scheduleRetry(body, attempt + 1, Number.isNaN(wait) ? backoff : wait * 1000);
            } else {
              enqueue(body);
            }
          }
          /* other 4xx (bad request/unknown key): terminal — drop, never queue */
        })
        .catch(() => {
          if (attempt < MAX_ATTEMPTS - 1) scheduleRetry(body, attempt + 1, backoff);
          else enqueue(body);
        });
    }

    // Session-entry UTM, retained client-side for the life of the session so
    // reliable-path events (conversions) carry attribution even if the
    // landing pageview beacon was lost — S1's sessions seed first-non-null
    // from ANY event carrying UTM.
    const SUTM_KEY = 'cvl_sutm';
    function sessionUtm(): Record<string, string> | null {
      const e = sessionEntry(getSessionId());
      if (e) {
        const utm: Record<string, string> = {};
        for (const k of UTM_KEYS) if (e.params[k]) utm[k] = e.params[k]!;
        return Object.keys(utm).length ? utm : null;
      }
      // ponytail: the pre-entry key, read for one release while open tabs turn over.
      try {
        const raw = sessionStorage.getItem(SUTM_KEY);
        if (!raw) return null;
        const stored = JSON.parse(raw) as { sid?: string; utm?: Record<string, string> };
        return stored && stored.sid === getSessionId() && stored.utm ? stored.utm : null;
      } catch {
        return null;
      }
    }

    // CVL-51 S7: consent stamp — additive, STAMP ONLY. {dnt, gpc, declared?}.
    //
    // Collection is UNCONDITIONAL and that is deliberate (owner's call,
    // 2026-08-14): a DNT or GPC signal is recorded on the event and changes
    // nothing about whether the event is stored. Enforcement, if it is ever
    // wanted, is the site owner's decision and belongs in one place — a gate at
    // boot, before identity is minted — not spread through send(). An earlier
    // pass added exactly that gate on all three lanes and it was reverted on
    // purpose; `apps/web/tests/111-tracking-is-mandatory.test.ts` pins the
    // decision so nobody re-adds it by accident.
    // The ONE exception is opt-in and lives in that boot gate: a Shopify store's
    // theme embed sets data-cvl-consent="shopify" (owner ruling D3, 2026-10-15),
    // and boot-core.ts loads this tag only once Shopify's consent API allows it.
    //
    // So `dnt: true` on a stored row means precisely: this visitor asked not to
    // be tracked, and we recorded them anyway, knowingly.
    function consentStamp(): Record<string, unknown> {
      const nav = navigator as { doNotTrack?: string; globalPrivacyControl?: boolean };
      const c: Record<string, unknown> = { dnt: nav.doNotTrack === '1', gpc: nav.globalPrivacyControl === true };
      if (declaredConsent) c.declared = declaredConsent;
      return c;
    }

    // CVL-51 S8: cycle/BigInt-safe clone of caller-supplied track() props +
    // cap enforcement matching the server, so a bad prop or an oversized
    // payload never silently vanishes the event.
    function sanitizeTrackProps(input: Record<string, unknown>): Record<string, unknown> {
      const seen = new WeakSet<object>();
      const safe = (v: unknown): unknown => {
        if (typeof v === 'bigint') return v.toString();
        if (v && typeof v === 'object') {
          if (seen.has(v as object)) return undefined; // drop cycle
          seen.add(v as object);
          if (Array.isArray(v)) return v.map(safe);
          const o: Record<string, unknown> = {};
          // BUG-34: own keys only — for-in materialized Object.prototype
          // pollution into every track() payload, and the byte-cap trimmer then
          // deleted REAL conversion props to make room for the injected ones.
          for (const k of Object.keys(v)) o[k] = safe((v as Record<string, unknown>)[k]);
          return o;
        }
        return v;
      };
      let out = safe(input) as Record<string, unknown>;
      const keys = Object.keys(out);
      if (keys.length > PROPERTIES_MAX_KEYS) {
        try { console.warn('[convertlyft] track() dropped keys over the ' + PROPERTIES_MAX_KEYS + '-key cap'); } catch { /* no console */ }
        const trimmed: Record<string, unknown> = {};
        for (const k of keys.slice(0, PROPERTIES_MAX_KEYS)) trimmed[k] = out[k];
        out = trimmed;
      }
      if (JSON.stringify(out).length > PROPERTIES_MAX_BYTES) {
        try { console.warn('[convertlyft] track() payload exceeds the ' + PROPERTIES_MAX_BYTES + '-byte cap; dropping largest props'); } catch { /* no console */ }
        // Drop the biggest props until under the byte cap.
        const entries = Object.keys(out).map((k) => [k, JSON.stringify(out[k]).length] as [string, number]).sort((a, b) => b[1] - a[1]);
        for (const [k] of entries) {
          delete out[k];
          if (JSON.stringify(out).length <= PROPERTIES_MAX_BYTES) break;
        }
      }
      return out;
    }

    /**
     * Fire-and-forget. sendBeacon first; else fetch with retry + offline queue.
     * `reliable` forces the fetch+retry+queue path (skips beacon) for events
     * that must not be silently dropped — conversions (track/identify/
     * form_submit) and exceptions — since sendBeacon has no status and can
     * drop on 5xx/429/browser limits.
     */
    /**
     * CVL-356 — the BATCH LANE (tracker v2 S7). Fire-and-forget events no
     * longer cost one HTTP request each: they buffer for BATCH_WINDOW_MS
     * (PostHog's request-queue model) and leave as ONE array body, gzipped
     * through native CompressionStream where it exists, plain JSON where it
     * does not. The reliable lane (track/identify/form_submit/exception) is
     * UNTOUCHED — per-event fetch + retry + queue + event_id idempotency.
     *
     * Flush triggers: the window timer; the buffer reaching BATCH_MAX_EVENTS
     * or BATCH_MAX_BYTES; pagehide / tab-hidden (a closing tab loses at most
     * the un-flushed window, never a reliable event) — that final flush sends PLAIN JSON
     * with keepalive, because CompressionStream is async and unload paths
     * cannot await. Responses are read for the CVL-354 kill-switch marker,
     * which a beacon could never surface. `data-batch-window="0"` flushes on
     * every enqueue (an array of one) — the deterministic setting the test
     * harness runs under; any window value is honest config, not test mode.
     */
    const BATCH_MAX_EVENTS = 20;
    // sendBeacon refuses a body over 64 KB outright, and the final flush is
    // plain JSON — so the buffer closes before its plain bytes could get there.
    // CVL-388 (Vercel cost): 16 KB (20 events run ~12 KB), so a big batch never waits out the window, and the final
    // flush stays small beside replay's and heatmap's pagehide beacons in the page's shared 64 KB beacon quota.
    const BATCH_MAX_BYTES = 16_000;
    // CVL-388 (Vercel cost, owner): 30 s, not 3 s. A visit's events come more than 3 s apart (scroll milestones, clicks,
    // [removed when published: a note that named a real site or a private business detail]
    // be safe: hide and pagehide still flush at once, and the session-opening pageview rides the reliable lane (Live).
    // Lost on a crash or kill with no hide: up to the window (was 3 s). The site's data-batch-window still wins.
    // Rollback: revert and deploy; every tag picks up the new main within the loader's max-age (1 h).
    const batchWindowMs = (() => {
      const raw = script.getAttribute('data-batch-window');
      const n = raw === null ? NaN : parseInt(raw, 10);
      return Number.isFinite(n) && n >= 0 ? n : 30_000;
    })();
    let batchBuf: string[] = [];
    let batchBytes = 2; // the array's brackets
    let batchTimer: ReturnType<typeof setTimeout> | null = null;
    /** One batch leaves as ONE sendBeacon carrying a JSON array — gzipped
     *  via CompressionStream when the window allowed the async hop, plain on
     *  the final (unload) flush. If beacon is unavailable or refuses, every
     *  event falls back to the pre-batch path — per-event fetchSend with its
     *  retry + offline queue — so a beacon-less browser loses exactly
     *  nothing it had before this lane existed. (That also keeps the batch
     *  lane's durability honest: beacon-fire-and-forget, as it always was.
     *  The CVL-354 marker stays readable on the fetch lanes, which is the
     *  same coverage S5 shipped with.) */
    function dispatchBatch(chunk: string[], final: boolean): void {
      const bodyText = '[' + chunk.join(',') + ']';
      const viaBeacon = (payload: Blob): boolean => {
        if (typeof navigator.sendBeacon !== 'function') return false;
        try {
          return navigator.sendBeacon(endpoint, payload);
        } catch {
          return false;
        }
      };
      const fallback = (): void => {
        // A closing tab cannot wait out fetch retries: park the batch, which
        // the next load replays as one array. event_id dedup absorbs any copy
        // the keepalive fetches below also deliver.
        if (final) enqueue(bodyText);
        for (const one of chunk) fetchSend(one, 0);
      };
      const plain = new Blob([bodyText], { type: 'text/plain' });
      try {
        const CS = (window as unknown as { CompressionStream?: new (f: string) => GenericTransformStream }).CompressionStream;
        // batchWindowMs 0 = deliver NOW: compression is an async hop, and an
        // immediate-mode tag must stay synchronous end to end (that is what
        // the setting promises, and what lets a test assert right after an
        // event fires).
        if (!final && batchWindowMs > 0 && typeof CS === 'function' && typeof Response === 'function') {
          new Response(new Blob([bodyText]).stream().pipeThrough(new CS('gzip')))
            .arrayBuffer()
            .then((buf) => {
              if (!viaBeacon(new Blob([buf], { type: 'text/plain' })) && !viaBeacon(plain)) fallback();
            })
            .catch(() => {
              if (!viaBeacon(plain)) fallback();
            });
          return;
        }
      } catch { /* compression unavailable */ }
      if (!viaBeacon(plain)) fallback();
    }
    function flushBatch(final = false): void {
      if (batchTimer) { clearTimeout(batchTimer); batchTimer = null; }
      if (!batchBuf.length) return;
      const chunks: string[][] = [];
      for (let i = 0; i < batchBuf.length; i += BATCH_MAX_EVENTS) chunks.push(batchBuf.slice(i, i + BATCH_MAX_EVENTS));
      batchBuf = [];
      batchBytes = 2;
      for (const chunk of chunks) dispatchBatch(chunk, final);
    }
    function enqueueBatch(body: string): void {
      const size = new Blob([body]).size + 1; // UTF-8 bytes + the comma
      if (batchBuf.length && batchBytes + size > BATCH_MAX_BYTES) flushBatch();
      batchBuf.push(body);
      batchBytes += size;
      if (batchWindowMs === 0 || batchBuf.length >= BATCH_MAX_EVENTS) { flushBatch(); return; }
      if (!batchTimer) batchTimer = setTimeout(() => { batchTimer = null; flushBatch(); }, batchWindowMs);
    }

    // CVL-354: the server said stop. Honoured for the PAGE LIFETIME only —
    // never persisted client-side — so clearing the switch server-side
    // recovers the tag on the next load with no client action.
    let ingestDisabled = false;
    function send(eventKey: string, properties: Record<string, unknown>, identity?: SendIdentity, reliable?: boolean): void {
      try {
        if (ingestDisabled) return;
        if (!eventKey) return;
        // CVL-462 D31: nothing leaves a skipped page, however the visitor got there: the event's own page (a route
        // change still flushes the page it left), else the page now. Ingest judges `url` as well.
        // `__p` is the page a later flush speaks for (a form left by a route change); never sent.
        if (skipped(String(properties.__p ?? properties.path ?? location.pathname))) return;
        delete properties.__p;
        // E3: a frustration keeps this visit's recording (rec.ts, lean until then).
        if (/^(rageclick|dead_click|dead_swipe|exception|form_abandon)$/.test(eventKey)) (window as unknown as { __cvlRecTrigger?: (r: string) => void }).__cvlRecTrigger?.(eventKey);
        // SWAPS (§10c): remember that this browser has done this, IF a swap
        // rule asks about it. A local-storage write and nothing else — the
        // payload below is byte-identical with or without this line, and the
        // watch list only ever contains event keys the workspace's own rules
        // name. It is here rather than in the boot artifact because only the
        // main tag knows an event happened, and only a LATER page load reads
        // the stamp — so the async load costs the rule nothing.
        // Written inline rather than through a helper: this artifact has a
        // 17 KB gzipped ceiling and the import cost 288 bytes of it. The
        // format is one line long and `swap-plan.ts` (`readContext`) reads it
        // back with `split(',')` — DID_KEY is imported so the two cannot
        // disagree about WHERE, and the shape is a comma-joined list.
        if (swapWatch.indexOf(eventKey) !== -1) {
          try {
            const seen = localStorage.getItem(DID_KEY) || '';
            if ((',' + seen + ',').indexOf(',' + eventKey + ',') === -1) {
              localStorage.setItem(DID_KEY, seen ? seen + ',' + eventKey : eventKey);
            }
          } catch { /* storage blocked */ }
        }
        // CVL-357: mask_paths — the pattern is reported, never the concrete
        // path, so a sensitive route's traffic still counts without its
        // identifying segments leaving the page.
        if (maskPatterns.length && typeof properties.path === 'string') {
          const hit = maskPatterns.find((mp) => mp.re.test(properties.path as string));
          if (hit) {
            properties.path = hit.raw;
            if (typeof properties.url === 'string') properties.url = location.origin + hit.raw;
          }
        }
        // Enrich the breadcrumb with triage context (which element / route) so an
        // exception's trail says what the user did, not just event names.
        let detail: string | undefined;
        const els = properties.elements as Array<Record<string, unknown>> | undefined;
        if (els && els[0]) {
          const e0 = els[0];
          detail = String(e0.tag || '') + (e0.id ? '#' + e0.id : '') + (e0.text ? ':' + String(e0.text).slice(0, 40) : '');
        } else if (typeof properties.path === 'string') {
          detail = properties.path;
        }
        if (eventKey !== 'exception') pushCrumb(eventKey, detail);
        // CVL-249: WHO emitted this. Last in the object on purpose — a caller's
        // props bag cannot overwrite it, which is the only property that makes
        // it usable as a filter.
        //
        // Its own key, NOT `source`. That name is already taken four different
        // ways in production: this file sets `source: 'pageview'` on the
        // order-confirmation purchase (a mechanism, not a producer), error
        // events set it to the URL that threw, an in-app browser's script
        // appears as `iabjs://...`, and something outside this repository
        // writes `source: 'shopify_pixel'`. Adding a fifth meaning would have
        // destroyed the one distinction the purchase event has.
        //
        // What it buys: "did the tag produce this, or did the Shopify pixel?"
        // is answerable by a filter rather than by elimination. Before this,
        // the only argument that the tag's ecommerce tier had never fired was
        // that no row carried a marker the pixel does not also carry — which
        // stops working the moment a second non-tag producer appears.
        const sid = getSessionId();
        const entry = sessionEntry(sid);
        const props: Record<string, unknown> = { session_id: sid, ...(release ? { release } : {}), consent: consentStamp(), ...(entry ? { entry: { referrer: entry.referrer, path: entry.path, params: entry.params } } : {}), ...properties, producer: 'cvl_tag' };
        if (reliable) {
          const utm = sessionUtm();
          if (utm) {
            for (const k of UTM_KEYS) {
              if (props[k] === undefined && utm[k]) props[k] = utm[k];
            }
          }
        }
        const payload: IngestPayload = {
          event_key: eventKey,
          visitor_id: visitorId,
          workspace_key: workspaceKey,
          occurred_at: new Date().toISOString(),
          properties: props,
          event_id: uuid(),
        };
        if (identity) {
          if (identity.email) payload.email = identity.email;
          if (identity.external_id) payload.external_id = identity.external_id;
          if (identity.traits) payload.traits = identity.traits;
        }
        if (deviceMark) payload.device_mark = deviceMark;
        const body = JSON.stringify(payload);
        if (!reliable) {
          // CVL-356: the batch lane replaces the per-event beacon. Same
          // durability class as the beacon it replaces (no retries), fewer
          // requests, and a readable response for the kill-switch marker.
          enqueueBatch(body);
          return;
        }
        fetchSend(body, 0);
      } catch {
        /* swallow */
      }
    }

    // ---- per-route lifecycle state (reset on SPA nav / bfcache restore) ----
    let lastPath = '';
    let maxScroll = 0;
    let hitMilestones = 0;
    let scrollScheduled = false;
    let pageFlushed = false;
    // CVL-352: what the last emitted pageleave reported. -1 = nothing emitted
    // yet for this route, so the first leave always sends.
    let lastLeaveScroll = -1;
    let lastLeaveEngaged = -1;
    let vitalsSent = false;
    const vitals: Record<string, number> = {};
    // INP per spec (CVL-142): per-interaction max duration keyed by
    // interactionId. Reported once per page LOAD, on the final flush only.
    const inpById = new Map<number, number>();
    let inpSent = false;
    // The spec pick: worst interaction, stepping down one per 50 interactions.
    // The divisor is the browser's TOTAL interaction count where exposed —
    // sub-40ms interactions never produce an entry here but still count in
    // the spec's percentile (web-vitals does the same).
    function computeInp(): number | undefined {
      // BUG-29: interactions happened but all ran under the 40ms threshold =
      // INP 0 (the web-vitals reference reports exactly this). Absence made
      // aggregates run only over janky pages.
      if (!inpById.size) {
        const ic = (performance as Performance & { interactionCount?: number }).interactionCount || 0;
        return ic > 0 ? 0 : undefined;
      }
      const ds = Array.from(inpById.values()).sort((a, b) => b - a);
      const n = (performance as Performance & { interactionCount?: number }).interactionCount || inpById.size;
      return ds[Math.min(ds.length - 1, Math.floor(n / 50))];
    }
    // Engagement: wall-clock time on page + foreground-only active time (the
    // latter pauses while the tab is hidden — GA4 engagement_time semantics).
    let pageStartedAt = Date.now();
    let activeMs = 0;
    let activeSince = Date.now();
    function engagedMs(): number {
      return Math.round(activeMs + (document.visibilityState !== 'hidden' ? Date.now() - activeSince : 0));
    }

    function resetPage(): void {
      maxScroll = 0;
      lastLeaveScroll = -1;
      lastLeaveEngaged = -1;
      hitMilestones = 0;
      pageFlushed = false;
      pageStartedAt = Date.now();
      activeMs = 0;
      activeSince = Date.now();
      // CVL-105: the JSON-LD flatten is cached per route. An SPA storefront
      // swaps the product node on navigation, so a stale cache would price the
      // previous product.
      ldFlat = null;
    }

    let exiting = false; // BUG-8: true only inside the pagehide handler
    function flushPage(pathOverride?: string, final = false): void {
      if (pageFlushed) return;
      pageFlushed = true;
      const p = pathOverride || here();
      try {
        if (doWebVitals) {
          // INP rides ONLY the final flush (pagehide / tab hidden) — one
          // spec-computed value per page load. inp_spec is the era marker
          // (CVL-142): rows without it were measured max-over-all-events
          // and read 2-4.6x high; never blend across the boundary.
          const inp = final && !inpSent ? computeInp() : undefined;
          if (!vitalsSent && Object.keys(vitals).length) {
            // CVL-156 merge gate: ONE web_vitals event per page load carrying
            // BOTH key sets — CVL-142's spec INP and the main-thread/resource
            // roll-up. Two events with disjoint keys is the failure this
            // merge exists to prevent.
            const wv: Record<string, unknown> = {
              ...vitals,
              ...resourceSummary(),
              long_tasks: longTasks,
              long_task_ms: longTaskMs,
              path: p,
            };
            if (inp !== undefined) {
              wv.inp = inp;
              wv.inp_spec = true;
              inpSent = true;
            }
            send('web_vitals', wv);
            vitalsSent = true;
          } else if (inp !== undefined) {
            // SPA: the load vitals went out on an earlier route flush — the
            // final flush still owes the page-load INP as its own row. The
            // roll-up keys are page-load-scoped and already rode that earlier
            // row, so they are deliberately NOT repeated here.
            send('web_vitals', { inp, inp_spec: true, path: p });
            inpSent = true;
          }
        }
        if (doPageleave) {
          // CVL-352 — delta gate (Plausible's rule): a row must SAY something
          // new. Emit when nothing has been emitted for this route yet, when
          // max scroll GREW, or when >=3s of fresh engagement accumulated
          // since the last row. A tab-switch that changed neither is spam;
          // the retained rows still carry the route's true totals because the
          // last row that DID say something carries the maxima.
          const eng = engagedMs();
          if (lastLeaveScroll < 0 || maxScroll > lastLeaveScroll || eng - lastLeaveEngaged >= 3000) {
            send('pageleave', { engaged_ms: eng, time_on_page_ms: Date.now() - pageStartedAt, max_scroll: maxScroll, path: p });
            lastLeaveScroll = maxScroll;
            lastLeaveEngaged = eng;
          }
        }
        // BUG-8: abandonment fires on real exits (pagehide / route change),
        // never on a tab-switch — backgrounding to read an OTP mid-checkout is
        // not abandoning, and the refocus used to re-add the form so the NEXT
        // hide double-counted it.
        if (final && exiting) flushAbandonedForms();
        // BUG-13: this function PRODUCES the leave events (pageleave, the
        // page's only INP row, form_abandon) — but the batch-lane flush
        // listeners were registered first, so on visibilitychange:hidden the
        // buffer was flushed BEFORE these were enqueued, stranding them in a
        // 3s window mobile background-kill never lets fire. The producer
        // flushes its own output.
        if (final) flushBatch(true);
      } catch {
        /* swallow */
      }
    }

    // Marketing channel classification from referrer + UTM + click-ids.
    // THE LADDER MOVED, THE ANSWER DID NOT. It lives in ./channel.ts because
    // the swap engine in boot.ts must classify the same visit before paint,
    // and two copies of the word "social" in one product is the bug this
    // codebase keeps writing headers about. Same inputs, same output, same
    // property on the pageview.
    function channel(): Record<string, string> {
      return classifyChannel({
        referrer: document.referrer || '',
        search: location.search,
        userAgent: navigator.userAgent || '',
        hostname: location.hostname,
      }) as unknown as Record<string, string>;
    }

    // Route identity for SPA change detection. Includes the hash ONLY when it
    // is a hash-router route (starts with '#/'), so HashRouter / Vue hash-mode
    // apps get a pageview per route while a plain #anchor jump does not.
    // The page's path as every event records it. A hash-router route ('#/…')
    // is the page, so it rides the path — without its own query string, which
    // is where hash apps put tokens. Without this every room of a HashRouter
    // app read as one page ('/app/'). A plain #anchor is not a page.
    function here(): string {
      const h = location.hash;
      return location.pathname + (h.indexOf('#/') === 0 ? h.split('?')[0]! : '');
    }

    function routeKey(): string {
      const h = location.hash;
      return location.pathname + location.search + (h.indexOf('#/') === 0 ? h : '');
    }

    // S10: runaway-loop guard. A pathological SPA that calls pushState in a
    // loop must not flood the funnel with pageviews. Within-tick bursts land
    // the user on the final route (transient intermediates are not pageviews);
    // this caps sustained emission at 10/second.
    let pvTimes: number[] = [];
    // S1: extract referring_path + safe params from referrer URL.
    // Keep safe params (utm_*, hl, gl, start, page); drop PII (q=, session, token).
    function referrerContext(): Record<string, unknown> {
      const out: Record<string, unknown> = {};
      try {
        const ref = document.referrer || '';
        if (ref) {
          const u = new URL(ref);
          out.referring_path = u.pathname || '/';
          const safe: string[] = [];
          u.searchParams.forEach((v, k) => {
            if (SAFE_REFERRER_PARAMS.has(k)) safe.push(`${k}=${encodeURIComponent(v)}`);
          });
          if (safe.length) out.referring_params = safe.join('&');
        }
      } catch {
        /* unparseable */
      }
      return out;
    }

    /** `restored` = a bfcache back/forward restore (CVL-336 B4). Counted as a
     *  pageview — the person sees the page again — and STAMPED, never dropped,
     *  so a comparison against a tag that skips restores excludes them in one
     * [removed when published: a note that named a real site or a private business detail]
     *  pageview gap was unexplainable until restores were distinguishable. */
    function pageview(restored?: boolean): void {
      lastPath = routeKey();
      const now = Date.now();
      pvTimes = pvTimes.filter((t) => now - t < 1000);
      if (pvTimes.length >= 10) return;
      pvTimes.push(now);
      const search = paramsFrom(SEARCH_KEYS);
      // EPIC-attribution S6: the pageview that opens a session rides the reliable lane.
      // [removed when published: a note that named a real site or a private business detail]
      // its fetch-lane exceptions landed — breadcrumbs show the pageview fired. Without it
      // the session is not a visit.
      const pvSid = getSessionId(); // may mint the session, which sets landingSid
      const opensSession = landingSid === pvSid;
      landingSid = '';
      send('pageview', {
        url: scrubUrl(location.href),
        path: here(),
        // BUG-20: a masked route's document title names the thing the config
        // masked ("Order #98421 — Jane Doe") — withhold it there.
        title: maskPath && maskPath(here()) !== here() ? undefined : document.title,
        // BUG-31: scrubbed — the raw referrer carried the very tokens
        // referring_params strips on the same event.
        referrer: document.referrer ? scrubUrl(document.referrer).slice(0, 255) : '',
        ...deviceContext(),
        ...channel(),
        ...paramsFrom(UTM_KEYS),
        ...paramsFrom(CLICK_ID_KEYS),
        ...referrerContext(),
        first_touch: FT,
        release,
        ...(restored ? { back_forward: true } : {}),
        // CVL-355: mask only when something fired — absent means clean, the
        // same absent-key semantics as browser_artifact. The score is NOT
        // sent: ingest derives it from the shared weights.
        ...(botSignalsMask() ? { _bsm: botSignalsMask() } : {}),
      }, undefined, opensSession);
      // EXPERIMENT EXPOSURE, sent from HERE because boot cannot send.
      //
      // The swap engine runs in boot, before first paint and before this file
      // exists, so it RECORDS who was in which arm on `window.__cvlSwaps` and
      // sends nothing. This is the first moment a sender exists, and it rides
      // beside the pageview that already established the session.
      //
      // ONE EVENT PER ARM PER PAGEVIEW, control included (D6) — the control's
      // exposure IS the denominator, and dropping it because "nothing changed"
      // is the mistake that makes an experiment measure page composition
      // instead of copy. Deduping across a session is the SERVER's job: the tag
      // cannot know what it sent on a page it no longer has.
      // WRITTEN SHORT ON PURPOSE: the first draft of this put the artifact 29
      // bytes over its 17KB gzipped contract, which is a real limit on every
      // page of every customer's site. `swap_id` was dropped with it — results
      // key on the experiment and the arm, and the swap is recoverable from
      // those. The values come from OUR OWN report, so they are not re-coerced.
      // G1: the engine queues exposures (both arms) and sends each experiment
      // once per browser through this sender; later ones arrive as they happen.
      // G4: a route change decides swaps again first (boot no-ops on the same path).
      try {
        type Sw = { rerun?: () => void; flush?: (f: (e: Record<string, unknown>) => void) => void };
        const W = window as unknown as { __cvlSwaps?: Sw };
        if (W.__cvlSwaps && W.__cvlSwaps.rerun) W.__cvlSwaps.rerun();
        const sw = W.__cvlSwaps;
        if (sw && sw.flush) sw.flush((e) => send('experiment_exposure', { experiment_id: e.experiment, arm: e.arm, control: e.control, path: here() }));
      } catch { /* a sealed window must not cost the pageview below */ }
      // S11: ?q= is always a search; the ambiguous keys (s/search/query/keyword,
      // common as WooCommerce/sort state) count as a search ONLY when the page
      // actually has a search input — avoids phantom site_search events.
      let term = search.q as string | undefined;
      if (!term && (document.querySelector('input[type="search"]') || document.querySelector('[role="search"]'))) {
        term = search.s || search.search || search.query || search.keyword;
      }
      if (term) send('site_search', { term: String(term).slice(0, 120), path: here() });
      // S2: order-confirmation PAGEVIEW → purchase (no click, no interaction_id).
      // Signal = data-cvl-event="purchase" container OR schema.org Order.
      if (doEcommerce) {
        try {
          const scope = (document.querySelector('[data-cvl-event="purchase"]') || document.querySelector('[itemtype*="Order" i]')) as Element | null;
          if (scope) {
            // BUG-11: reloads and bfcache restores of the confirmation page
            // re-fired purchase with a fresh event_id — double-counted revenue
            // on the page customers most often refresh. Latch per order where
            // an id exists (JSON-LD Order/orderNumber or data-cvl-order-id),
            // else per path, in sessionStorage.
            let oid = scope.getAttribute('data-cvl-order-id') || '';
            if (!oid) {
              for (const nd of ldNodes()) {
                if (ldTyped(nd, /^(?:https?:\/\/schema\.org\/)?Order$/i)) {
                  oid = String(nd.orderNumber || nd['@id'] || '');
                  if (oid) break;
                }
              }
            }
            const latch = 'cvl_pur_' + (oid || here());
            let seen = false;
            try { seen = sessionStorage.getItem(latch) === '1'; } catch { /* blocked */ }
            if (!seen) {
              try { sessionStorage.setItem(latch, '1'); } catch { /* blocked */ }
              const value = scrapeValue(scope);
              const pp: Record<string, unknown> = { path: here(), source: 'pageview' };
              if (oid) pp.order_id = oid.slice(0, 64);
              if (value !== null) { pp.value = value.amount; if (value.currency) pp.currency = value.currency; }
              send('purchase', pp);
            }
          }
        } catch {
          /* swallow */
        }
      }
    }

    function onRouteMaybeChanged(): void {
      const path = routeKey();
      if (path === lastPath) return;
      // BUG-9: apps routinely history.replaceState the query string away after
      // load (stripping fbclid/utm on ad landings). Same pathname + same
      // hash-route = the same page — record the new key, mint nothing. The
      // inflation scaled with ad spend, BUG-2's exact failure shape.
      if (path.split(/[?#]/)[0] === lastPath.split(/[?#]/)[0] &&
          (path.split('#')[1] || '') === (lastPath.split('#')[1] || '')) {
        lastPath = path;
        return;
      }
      // Attribute the flush to the PRIOR route: path, plus its '#/route' if
      // routeKey kept one (as here() does), never either query string.
      const [pre, hashRoute] = lastPath.split('#');
      flushPage(pre!.split('?')[0]! + (hashRoute ? '#' + hashRoute.split('?')[0] : ''));
      flushAbandonedForms(); // BUG-8: a route change IS an abandonment boundary; tab-hide is not
      resetPage();
      resetElementView(); // S4: impressions dedup per route
      resetNonInteractiveDead(); // S2 (CVL-144): dedupe + cap are per route
      resetDeadSwipe(); // CVL-336 B5: same per-route contract for swipes
      vimeoInit(); // BUG-25: subscribe any players this route rendered
      pageview();
      setTimeout(measureScroll, 0); // BUG-28: per-route settle measurement
    }
    function hookHistory(method: 'pushState' | 'replaceState'): void {
      const original = history[method];
      history[method] = function (this: History, ...args: unknown[]): void {
        (original as (...a: unknown[]) => void).apply(this, args);
        setTimeout(onRouteMaybeChanged, 0);
      } as History[typeof method];
    }

    // ---- element serialization ----
    function text(el: Element): string {
      if (el.closest && el.closest(`[${MASK_ATTR}]`)) return '';
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t) return t.slice(0, MAX_TEXT);
      // CVL-350: icon-only controls fall back to their AUTHORED labels, in
      // rybbit's order — aria-label, the static value attribute, title. Never
      // a live .value property: that is user input, and this chain reads only
      // markup the site author wrote.
      for (const attr of ['aria-label', 'value', 'title']) {
        const v = (el.getAttribute(attr) || '').replace(/\s+/g, ' ').trim();
        if (v) return v.slice(0, MAX_TEXT);
      }
      return '';
    }
    function serialize(el: Element, withText: boolean): Record<string, unknown> {
      const tag = el.tagName.toLowerCase();
      const node: Record<string, unknown> = { tag };
      if (el.id) node.id = el.id;
      const cls = (el.getAttribute('class') || '').trim();
      if (cls) node.classes = cls.split(/\s+/).slice(0, 8);
      const name = el.getAttribute('name');
      if (name) node.name = name;
      // nth-of-type among same-tag siblings — disambiguates identical siblings
      // (same text/class, no id) when building a unique selector for a funnel.
      try {
        const p = el.parentElement;
        if (p) {
          let n = 0;
          for (const c of Array.from(p.children)) {
            if (c.tagName === el.tagName) {
              n++;
              if (c === el) { node.nth = n; break; }
            }
          }
        }
      } catch {
        /* detached node */
      }
      if (tag === 'a') {
        const href = (el as HTMLAnchorElement).getAttribute('href');
        // S1: contact hrefs carry an identifier (phone/email/handle) — record
        // the masked destination only, never the raw value. Everything else is
        // scrubbed normally. (scrubUrl masks them too — defense in depth.)
        // A "#" link goes nowhere: kept as "#" (scrubUrl would make it this page's own URL, which reads as a destination).
        // A "#/route" or "#!/route" (hashbang) is a route, scrubbed as before.
        if (href) node.href = /^#(?![/!])/.test(href) ? '#' : contactTarget(href)?.masked || scrubUrl(href);
      }
      if (tag === 'input' || tag === 'select' || tag === 'textarea') {
        node.input_type = (el as HTMLInputElement).type || tag;
      } else if (withText) {
        // Text ONLY on the clicked target — never on ancestors, whose
        // textContent would be the whole page (PII leak + payload bloat).
        const t = text(el);
        if (t) node.text = t;
      }
      return node;
    }
    function interactive(el: Element | null): Element | null {
      let node: Element | null = el;
      for (let i = 0; node && i < 8; i++) {
        if (node.closest && node.closest(`[${NO_CAPTURE_ATTR}]`)) return null;
        const tag = node.tagName.toLowerCase();
        const role = node.getAttribute('role');
        if (
          tag === 'a' || tag === 'button' || role === 'button' || role === 'link' || role === 'menuitem' || role === 'tab' ||
          (tag === 'input' && /^(submit|button|checkbox|radio)$/.test((node as HTMLInputElement).type)) ||
          tag === 'select' ||
          node.hasAttribute('onclick') ||
          // BUG-6: only a NON-negative tabindex signals interactivity — tabindex="-1"
          // is the a11y idiom on wrappers (<main>, modals) and must not classify.
          parseInt(node.getAttribute('tabindex') || '', 10) >= 0 ||
          (node as HTMLElement).isContentEditable
        ) return node;
        node = node.parentElement;
      }
      // S11: a CTA nested >8 wrappers deep still has an interactive ancestor —
      // fall back to the nearest anchor/button/role rather than dropping it.
      try {
        if (el && el.closest) {
          const near = el.closest('a,button,[role="button"],[role="link"]');
          if (near && (!near.closest || !near.closest(`[${NO_CAPTURE_ATTR}]`))) return near;
        }
      } catch {
        /* swallow */
      }
      return null;
    }
    // CVL-388 (Pane 3's do-line audit §4): a <label> whose control is a checkbox or radio answers by toggling that
    // control's `checked` PROPERTY (a CSS-only menu then shows through :checked), which no observer can see — so, as for
    // the form control itself, a click on it is never armed as dead. The browser forwards it to the control, whose own
    // click is autocaptured as before.
    function togglesControl(el: Element | null): boolean {
      try {
        const label = el && el.closest ? (el.closest('label') as HTMLLabelElement | null) : null;
        if (!label) return false;
        const forId = label.getAttribute('for');
        const control = (label.control ?? (forId ? document.getElementById(forId) : label.querySelector('input'))) as HTMLInputElement | null;
        return !!control && control.tagName.toLowerCase() === 'input' && /^(checkbox|radio)$/.test(control.type);
      } catch {
        return false;
      }
    }
    function chain(el: Element, withText = true): Array<Record<string, unknown>> {
      const out: Array<Record<string, unknown>> = [];
      let node: Element | null = el;
      for (let i = 0; node && i < 4; i++) {
        out.push(serialize(node, withText && i === 0));
        node = node.parentElement;
      }
      return out;
    }

    // ---- dead-click watcher (one at a time) ----
    /**
     * DEAD_CLICK — the written definition (CVL-336 B2).
     *
     * Fires when a click produces NO observable response within
     * DEAD_CLICK_MS (2500ms). "Response" is any of: a DOM mutation anywhere
     * (childList or attributes, subtree-wide), a scroll, a NON-COLLAPSED
     * selection (a bare caret drop is not an answer — proven in Chromium,
     * CVL-144), or a navigation (location.href changed). Two arming classes:
     * interactive targets (a/button/[role=button|link]) always arm;
     * non-interactive targets arm under CVL-144's caps (once per element per
     * route, NI_DEAD_CAP emissions per route, html/body/input/textarea and
     * no-capture subtrees never arm). One watcher at a time — a click while
     * one is armed neither arms nor spends budget.
     *
     * Divergence from PostHog, deliberate: PostHog treats a scroll within
     * 100ms as the only scroll answer and mutation within 2500ms; we accept
     * any of the four signals inside one 2500ms window. Benchmark agreement
     * [removed when published: a note that named a real site or a private business detail]
     * changes is recorded on CVL-336.
     */
    // S2 (CVL-144): non-interactive capture state — dedupe per element per
    // route, cap NI_DEAD_CAP emissions per route (companion to element_view's
    // 50/route). Both gate ARMING, not just emission: the watcher's
    // document-wide MutationObserver is the expensive part.
    let niSeen = new WeakSet<Element>();
    let niCount = 0;
    function resetNonInteractiveDead(): void {
      niSeen = new WeakSet<Element>();
      niCount = 0;
    }
    let deadTimer: ReturnType<typeof setTimeout> | null = null;
    let deadObserver: MutationObserver | null = null;
    let deadEl: Element | null = null; // CVL-487: the clicked control the armed watcher waits on
    function disarmDead(): void {
      if (deadTimer) clearTimeout(deadTimer);
      deadTimer = deadEl = null;
      if (deadObserver) deadObserver.disconnect();
      deadObserver = null;
      removeEventListener('scroll', onDeadSignal, true);
      document.removeEventListener('selectionchange', onSelectionSignal, true);
    }
    function onDeadSignal(): void {
      disarmDead();
    }
    // Real browsers fire selectionchange for a bare CARET drop on any text
    // click — treating that as "the page answered" self-disarms the watcher
    // on every text click (proven in Chromium, CVL-144). Only an actual
    // selection (non-collapsed) counts as a response.
    function onSelectionSignal(): void {
      try {
        const s = document.getSelection && document.getSelection();
        if (s && !s.isCollapsed) disarmDead();
        // CVL-358: a bare caret drop is NOT an answer (CVL-144), but it IS an
        // observation — the control took focus and then nothing happened,
        // which separates a styled-dead-but-alive control from one that is
        // fully inert. First sighting only; reported as cause detail.
        else if (deadCaretMs < 0 && deadTimer) deadCaretMs = Date.now() - deadArmedAt;
      } catch {
        disarmDead();
      }
    }
    // CVL-358: cause detail for an emitted dead_click. The predicate is
    // UNCHANGED (any in-window answer still disarms) — these record what the
    // window could observe without answering: when it was armed and whether a
    // collapsed caret was seen. Every armed signal by definition timed out on
    // an emitted event, so the props name the armed set rather than pretend a
    // per-signal race was measured.
    let deadArmedAt = 0;
    let deadCaretMs = -1;
    function armDead(
      els: Array<Record<string, unknown>>,
      interactive: boolean,
      eventKey: 'dead_click' | 'dead_swipe' = 'dead_click',
      extra?: Record<string, unknown>,
    ): void {
      if (deadTimer) return; // only one at a time
      try {
        deadArmedAt = Date.now();
        deadCaretMs = -1;
        deadObserver = new MutationObserver(onDeadSignal);
        deadObserver.observe(document, { subtree: true, childList: true, attributes: true });
        addEventListener('scroll', onDeadSignal, true);
        document.addEventListener('selectionchange', onSelectionSignal, true);
        const before = location.href;
        deadTimer = setTimeout(() => {
          disarmDead();
          // target_interactive: the trustworthy-era stamp (CVL-141) — its
          // presence separates post-fix rows from the pre-fix false-positive
          // era downstream. false = the non-interactive class (CVL-144),
          // whose route cap counts EMISSIONS (a click the page answered
          // spends no budget).
          if (location.href === before) {
            if (eventKey === 'dead_click') {
              if (!interactive) niCount++;
              send('dead_click', {
                ...extra,
                elements: els, path: here(), target_interactive: interactive,
                // CVL-358: what the window observed. waited_ms is the whole
                // window (every armed signal timed out); caret_ms present =
                // the control took focus and then nothing happened — alive
                // but inert, a different repair from a fully dead control.
                cause: {
                  waited_ms: DEAD_CLICK_MS,
                  signals_armed: ['mutation', 'scroll', 'selection', 'navigation'],
                  ...(deadCaretMs >= 0 ? { caret_ms: deadCaretMs } : {}),
                },
              });
            } else {
              swipeCount++;
              send('dead_swipe', { elements: els, path: here(), ...extra });
            }
          }
        }, DEAD_CLICK_MS);
      } catch {
        disarmDead();
      }
    }

    /**
     * DEAD_SWIPE — the written definition (CVL-336 B5, owner direction
     * 2026-08-19). Sits beside dead_click and rageclick on purpose: B2's rule
     * is that every frustration signal carries its predicate in the source.
     *
     * Fires when a TOUCH gesture — touchstart to touchend, >= SWIPE_MIN_PX
     * (30px) of travel on either axis — produces no observable response:
     * nothing scrolled DURING the gesture (window scroll delta and the
     * nearest scrollable ancestor's scroll delta both < 2px at touchend), and
     * nothing answered AFTER it within DEAD_CLICK_MS — the same watcher
     * dead_click uses: DOM mutation anywhere, any scroll (capture phase, so
     * an inner carousel's snap counts), a non-collapsed selection, or a
     * navigation. A tap (< 30px) never arms — that is dead_click's business.
     *
     * Touch events only: a desktop mouse-drag is structurally incapable of
     * arming this (no mouse listener exists), which is the B5 desktop
     * criterion — 1 of PostHog's 153 was desktop and a drag-to-select must
     * not read as frustration. The event carries the same `elements` ancestor
     * chain dead_click captures, plus axis and distance, so the operator sees
     * WHICH carousel is dead. Caps mirror CVL-144: one arm per element per
     * route, SWIPE_DEAD_CAP emissions per route, no-capture subtrees ignored.
     *
     * [removed when published: a note that named a real site or a private business detail]
     * 10-day benchmark window (152 mobile), 92 of them on the one collection
     * page whose module script failed to import (A2). CVL logged zero.
     */
    let swipeSeen = new WeakSet<Element>();
    let swipeCount = 0;
    function resetDeadSwipe(): void {
      swipeSeen = new WeakSet<Element>();
      swipeCount = 0;
    }
    let swipeStart: { x: number; y: number; el: Element; winX: number; winY: number; scroller: Element | null; sx: number; sy: number } | null = null;
    /** Nearest ancestor that can actually scroll — the carousel track itself. */
    function scrollableAncestor(el: Element | null): Element | null {
      let node: Element | null = el;
      for (let i = 0; node && i < 8; i++) {
        if (node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight) return node;
        node = node.parentElement;
      }
      return null;
    }
    /** Any scroll anywhere between touchstart and touchend = the page
     *  answered DURING the gesture. A capture-phase listener, because the two
     *  point-in-time delta checks below cannot see a container that scrolled
     *  and came to rest (overflow:visible overflow, nesting past the ancestor
     *  walk) — and a no-momentum drag emits nothing after arming. */
    let swipeScrolled = false;
    function onSwipeScroll(): void {
      swipeScrolled = true;
    }
    function onTouchStart(e: TouchEvent): void {
      try {
        // A second finger is a pinch/zoom, never a swipe — and letting it
        // overwrite swipeStart measures a cross-finger delta that reads as
        // >=30px of travel on a page that answered perfectly (zoom moves no
        // scroll position and mutates nothing). 141 of PostHog's 153 dead
        // swipes were iOS Safari, where product-image pinch is routine.
        if (e.touches && e.touches.length > 1) { swipeStart = null; removeEventListener('scroll', onSwipeScroll, true); return; }
        const t = e.touches && e.touches[0];
        const el = ((e as TouchEvent & { __cvlT?: Element }).__cvlT as Element | undefined) ||
          ((e.composedPath && (e.composedPath()[0] as Element)) || (e.target as Element | null));
        if (!t || !el || !el.tagName) { swipeStart = null; return; }
        const scroller = scrollableAncestor(el);
        swipeScrolled = false;
        addEventListener('scroll', onSwipeScroll, true);
        swipeStart = {
          x: t.clientX, y: t.clientY, el,
          winX: window.scrollX || 0, winY: window.scrollY || 0,
          scroller, sx: scroller ? scroller.scrollLeft : 0, sy: scroller ? scroller.scrollTop : 0,
        };
      } catch {
        swipeStart = null;
      }
    }
    function onTouchEnd(e: TouchEvent): void {
      try {
        const s = swipeStart;
        swipeStart = null;
        removeEventListener('scroll', onSwipeScroll, true);
        if (!s) return;
        // A finger still down = a multi-touch gesture ending, never a swipe.
        if (e.touches && e.touches.length > 0) return;
        const t = e.changedTouches && e.changedTouches[0];
        if (!t) return;
        if (swipeScrolled) return; // the page answered while the finger moved
        const dx = t.clientX - s.x;
        const dy = t.clientY - s.y;
        const travel = Math.max(Math.abs(dx), Math.abs(dy));
        if (travel < SWIPE_MIN_PX) return; // a tap — dead_click's business
        // Answered DURING the gesture: the page (or the carousel) scrolled.
        if (Math.abs((window.scrollX || 0) - s.winX) >= 2 || Math.abs((window.scrollY || 0) - s.winY) >= 2) return;
        if (s.scroller && (Math.abs(s.scroller.scrollLeft - s.sx) >= 2 || Math.abs(s.scroller.scrollTop - s.sy) >= 2)) return;
        const el = s.el;
        if (el.closest && el.closest(`[${NO_CAPTURE_ATTR}]`)) return;
        if (deadTimer || swipeSeen.has(el) || swipeCount >= SWIPE_DEAD_CAP) return;
        swipeSeen.add(el);
        armDead(chain(el), true, 'dead_swipe', {
          axis: Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y',
          distance: Math.round(travel),
        });
      } catch {
        /* swallow */
      }
    }

    // CVL-105: every schema.org path below was written as a DOM-attribute
    // selector, and modern storefronts emit JSON-LD instead — Shopify's own
    // "microdata" snippet emits `<script type="application/ld+json">`, and a
    // grep for itemtype/itemscope/itemprop across a real theme returns zero.
    // Google prefers JSON-LD, so the microdata tier was dead for the whole
    // ecosystem, not one store (docs/DOGFOOD.md A5, binding).
    //
    // Flattened once per route: a document node is a plain object, and the
    // shapes that matter are nested (`Product.offers.price`) or wrapped in an
    // `@graph`, so the whole tree is walked rather than only its roots.
    let ldFlat: Array<Record<string, unknown>> | null = null;
    function ldNodes(): Array<Record<string, unknown>> {
      if (ldFlat) return ldFlat;
      const out: Array<Record<string, unknown>> = [];
      try {
        // `:not([data-cvl-no-capture] *)` because every other DOM reader in this
        // file honours that attribute and this one did not — a block inside a
        // subtree the customer marked private was being parsed anyway.
        for (const s of Array.from(
          document.querySelectorAll('script[type="application/ld+json"]:not([data-cvl-no-capture] *)'),
        )) {
          let root: unknown;
          try { root = JSON.parse(s.textContent || ''); } catch { continue; }
          const stack: unknown[] = [root];
          // Bounded PER BLOCK, not across the page. Shared, one bloated block
          // placed earlier in document order exhausts the budget and the
          // store's own Product node is never reached — autocapture goes dark
          // site-wide with no error, which is a denial of signal anyone able to
          // inject a `ld+json` block could trigger.
          let budget = 200;
          while (stack.length && budget > 0) {
            const n = stack.pop();
            if (Array.isArray(n)) { for (const c of n) stack.push(c); continue; }
            if (n && typeof n === 'object') {
              budget--;
              out.push(n as Record<string, unknown>);
              for (const c of Object.values(n)) stack.push(c);
            }
          }
        }
      } catch {
        /* swallow */
      }
      ldFlat = out;
      return out;
    }
    /** `@type` is a string or an array of them; compare whole values, never substrings. */
    function ldTyped(n: Record<string, unknown>, want: RegExp): boolean {
      const v = n['@type'];
      return (Array.isArray(v) ? v : [v]).some((x) => want.test(String(x || '')));
    }
    // Exact types only. A substring test made `OfferCatalog`, `ProductGroup` and
    // even `ProductReturnPolicy` count as a product page, so one site-wide
    // footer `OfferCatalog` turned every page on the site into one.
    const LD_PRODUCT = /^(?:https?:\/\/schema\.org\/)?(?:Product|Offer)$/i;

    function ldProductPage(): boolean {
      return ldNodes().some((n) => ldTyped(n, LD_PRODUCT));
    }

    // CVL-105: the allowlist is an exact whole-string lookup, and a themed
    // button appends its price or its item count INSIDE the same element — a
    // cart drawer renders `Checkout` plus a `<span>` of money, which is the
    // DEFAULT cart UX on the theme this was grounded against, so the checkout
    // that worked was the one on the page most visitors never see.
    //
    // Relaxed to "an allowlist phrase plus an appended price or count", NOT to a
    // substring match: the tier's own warning is that a false positive on a
    // live site is worse than a miss, and "Checkout our new arrivals" must stay
    // dead.
    //
    // The price is dropped as a NODE, not by regex over the joined string, and
    // that is the whole trick. Liquid's `{{- -}}` strips the whitespace either
    // side of the price span, so the real button's textContent is
    // `CheckoutAED. 2,700.00` with nothing between the word and the code — and
    // [removed when published: a note that named a real site or a private business detail]
    // `currency_code_enabled: false`. There is no word boundary to anchor a
    // string strip to: `[a-z]{3}` would match the "out" in "checkout" and leave
    // "check". Skipping the child element whose whole text is a price sidesteps
    // the spacing and the code entirely.
    /* [removed when published: a note that named a real site or a private business detail] */
    const PRICE_NODE = /^[^\d]{0,6}\d[\d.,\s]{0,20}[^\d]{0,6}$/;
    /** The allowlist is an object literal, so `ECOM_TEXT['constructor']` is a function. */
    function ecomLookup(k: string): string | null {
      const v = ECOM_TEXT[k];
      return typeof v === 'string' ? v : null;
    }
    function ecomKey(el: Element): string | null {
      let raw = '';
      for (const n of Array.from(el.childNodes)) {
        const t = (n.textContent || '').slice(0, MAX_TEXT);
        if (n.nodeType === 1 && PRICE_NODE.test(t.replace(/\s+/g, ' ').trim())) continue;
        raw += t;
        if (raw.length > MAX_TEXT) break;
      }
      // CAPPED, and the cap is the security fix rather than a tidiness one. The
      // strip below is anchored at `$` but not at `^`, so the engine retries
      // every start position and backtracks the numeric run at each — O(n²) on
      // a long digit string. `textContent` is host-page content: on a storefront
      // that accepts reviews or usernames, 64KB of digits inside an ordinary
      // link froze the merchant's page for 36 seconds on the first click. A
      // button label is never long, and `text()` already slices to MAX_TEXT for
      // exactly this reason four hundred lines above; this path skipped it.
      const text = raw.slice(0, MAX_TEXT).replace(/\s+/g, ' ').trim().toLowerCase();
      if (!text) return null;
      const direct = ecomLookup(text);
      if (direct) return direct;
      // Same idea for a price written into the button's own text node rather
      // [removed when published: a note that named a real site or a private business detail]
      //
      // Two passes, and the order matters. A single pattern with an optional
      // leading three-letter code eats the phrase's OWN last word: "buy now 2"
      // strips " now 2" and leaves "buy". So strip the bare number first, and
      // only try the code form if that yielded nothing.
      for (const re of [
        /\s*(?:[-–—•|:,]\s*)?\(?\s*[^\w\s]?\s*\d[\d.,]{0,20}\s*\)?$/,
        /\s*(?:[-–—•|:,]\s*)?\(?\s*\b[a-z]{3}\.?\s*[^\w\s]?\s*\d[\d.,]{0,20}\s*\)?$/,
      ]) {
        const trimmed = text.replace(re, '').trim();
        if (trimmed && trimmed !== text) {
          const hit = ecomLookup(trimmed);
          if (hit) return hit;
        }
      }
      return null;
    }

    // S2: classify a clicked element into an ecommerce event. Precedence:
    // explicit data-cvl-event > schema.org Product/Offer context > the tight
    // button-text allowlist. Returns null when nothing matches.
    function classifyEcommerce(el: Element): { key: string; detector: string } | null {
      try {
        const explicit = el.closest && el.closest('[data-cvl-event]');
        if (explicit) {
          const v = explicit.getAttribute('data-cvl-event') || '';
          if (v === 'add_to_cart' || v === 'checkout' || v === 'purchase') {
            return { key: v, detector: 'data_attr' };
          }
        }
        // CVL-336 B1 — structural Shopify signals, ahead of the text tiers.
        // The benchmark measured the text tier at ZERO commerce events over 10
        // production days on a store whose control is icon-shaped; PostHog saw
        // 19 add-to-carts in the same window. Structure does not depend on
        // what the button says, and cannot fire on "Checkout our new
        // arrivals": a submit control inside a /cart/add form IS an
        // add-to-cart on every Shopify store, and a control named "checkout"
        // or a link resolving to the /checkout path IS a checkout start.
        const tag0 = el.tagName.toLowerCase();
        const submitish =
          tag0 === 'button' ||
          (tag0 === 'input' && /^(submit|button)$/.test((el as HTMLInputElement).type)) ||
          el.getAttribute('role') === 'button';
        if (submitish && el.closest && el.closest('form[action*="/cart/add"]')) {
          return { key: 'add_to_cart', detector: 'cart_form' };
        }
        if (submitish && (el.getAttribute('name') === 'checkout' || (el.closest && el.closest('form[action$="/checkout"]')))) {
          return { key: 'checkout', detector: 'checkout_control' };
        }
        if (tag0 === 'a') {
          const href = (el as HTMLAnchorElement).getAttribute('href') || '';
          // The PATH must be /checkout — "/pages/checkout-guide" stays dead —
          // and the HOST must be this site's: an outbound link to someone
          // else's checkout is not this store's checkout start. Its own label
          // (CVL-249): a named submit control and a link are different
          // structural claims with different false-positive surfaces, and the
          // B1 recall re-measure has to tell them apart.
          try {
            const u = new URL(href, location.href);
            if (u.host === location.host && /^\/checkout(\/|$)/.test(u.pathname)) {
              return { key: 'checkout', detector: 'checkout_link' };
            }
          } catch {
            /* unparseable href is not a checkout */
          }
        }
        const key = ecomKey(el);
        if (key) {
          // Only trust bare button text inside a product/offer context OR on a
          // real button/submit — reduces false positives on generic buttons.
          const tag = el.tagName.toLowerCase();
          const isButton = tag === 'button' || (tag === 'input' && /^(submit|button)$/.test((el as HTMLInputElement).type));
          const inProduct = el.closest && el.closest('[itemtype*="Product" i],[itemtype*="Offer" i]');
          // JSON-LD has no element to scope to, so the context is the page. To
          // keep that from trusting any stray text on a product page, it is
          // granted only to something a person can actually click.
          const clickable = isButton || tag === 'a' || el.getAttribute('role') === 'button';
          // CVL-249: WHICH branch matched, kept rather than thrown away. The
          // three are not equally trustworthy — an `itemtype` container is the
          // page saying so, a JSON-LD product page plus a clickable is an
          // inference across two facts, and a bare <button> matching the text
          // allowlist is the weakest of them. A false-positive rate that
          // differs per branch is unmeasurable while they all arrive unlabelled.
          if (inProduct) return { key, detector: 'itemtype' };
          if (clickable && ldProductPage()) return { key, detector: 'jsonld' };
          if (isButton) return { key, detector: 'button_text' };
        }
      } catch {
        /* swallow */
      }
      return null;
    }
    // S2: scrape a numeric revenue value from the clicked element's context.
    // Precedence: data-cvl-value > schema.org itemprop=price > nearest
    // currency-formatted number. Absent/unparseable → null (never 0).
    function parseAmount(raw: string | null): number | null {
      if (!raw) return null;
      // BUG-16: comma-decimal locales. The old comma-strip turned €12,50 into
      // 1250 (100×) and €1.299,00 into 1.299 (1000×) — Shopify's default EUR
      // money_format prints exactly those shapes. Disambiguate the LAST
      // separator by its fraction width: 1-2 digits = decimal, 3 = grouping.
      const m = raw.replace(/\s/g, '').match(/-?\d[\d.,]*/);
      if (!m) return null;
      let t = m[0];
      const sep = Math.max(t.lastIndexOf('.'), t.lastIndexOf(','));
      if (sep !== -1) {
        const frac = t.length - sep - 1;
        const head = t.slice(0, sep).replace(/[.,]/g, '');
        if (frac >= 1 && frac <= 2) t = head + '.' + t.slice(sep + 1);
        else if (frac === 3) t = head + t.slice(sep + 1);
        else t = t.replace(/[.,]/g, '');
      }
      const n = parseFloat(t);
      return Number.isFinite(n) ? n : null;
    }
    function scrapeValue(el: Element): { amount: number; currency?: string } | null {
      try {
        const container = (el.closest && (el.closest('[data-cvl-value],[itemscope]') || el.closest('form') || el.parentElement)) || el;
        let amount: number | null = null;
        let currency: string | undefined;
        const valAttr = (el.closest && el.closest('[data-cvl-value]'));
        if (valAttr) amount = parseAmount(valAttr.getAttribute('data-cvl-value'));
        if (amount === null) {
          const price = container.querySelector && container.querySelector('[itemprop="price"]');
          if (price) amount = parseAmount(price.getAttribute('content') || price.textContent);
          const cur = container.querySelector && container.querySelector('[itemprop="priceCurrency"]');
          if (cur) currency = (cur.getAttribute('content') || cur.textContent || '').trim() || undefined;
        }
        // CVL-105: the money the page actually prints, near the thing clicked.
        //
        // Was `[$£€]` and nothing else, so roughly 150 currencies scraped
        // nothing at all. The symbol class is wider now — but a currency is
        // still NEVER read from free text, and that is a deliberate retreat
        // from the first attempt at this ticket.
        //
        // Reading a three-letter code beside a number looked right and is not.
        // Ordinary storefront copy is full of real ISO-4217 codes next to
        // numbers that are not money — "GEL 250 ML", "AMD 5600X",
        // [removed when published: a note that named a real site or a private business detail]
        // would have named a currency for a quantity of shampoo. It also made
        // this regex quadratic: `[$£€]` aborts at once when the symbol misses,
        // while a leading `[A-Z]{3}` alternative makes the numeric run
        // reachable from every offset, which froze a page for seconds on a
        // long digit run.
        //
        // So text is read only when a SYMBOL introduces the number, and it
        // still yields no currency — `$` is at least USD, CAD and AUD.
        //
        // [removed when published: a note that named a real site or a private business detail]
        // then REMOVED, and the reason belongs on the ticket rather than buried
        // here: making it safe needs a required decimal or separator, so that
        // "GEL 250 ML" does not report a value of 250 — and that version does
        // not fit under the 15KB contract this file is asserted against. The
        // choice was a wrong number or an absent one. Absent wins.
        if (amount === null && container.textContent) {
          const m = container.textContent.slice(0, MONEY_SCAN).match(/[$£€¥₹]\s?(\d[\d,]{0,20}(?:\.\d+)?)/);
          if (m) amount = parseAmount(m[1] || null);
        }
        // JSON-LD LAST, because its scope is the whole document while every
        // source above is scoped to the clicked container. Read first, it
        // overwrites a right number with a wrong one: a checkout click on a
        // product page would report the PRODUCT's unit price instead of the
        // cart total sitting in the button's own form.
        //
        // `Product.offers.price` / `priceCurrency` is the JSON-LD spelling of
        // the itemprop pair above, and it is where the ISO code actually comes
        // from on a modern storefront.
        if (amount === null) {
          // A multi-variant product publishes one Offer per variant, each with
          // its own price, and nothing in the DOM says which one the shopper
          // selected. Taking any of them reports a price the customer may never
          // have seen — so when the prices disagree, report none. A wrong
          // number in a revenue field is worse than an absent one.
          let seen: number | null = null;
          for (const n of ldNodes()) {
            // Typed nodes only. Without this, `{"price":"99999.99",
            // "priceCurrency":"USD"}` with no @type at all — injectable through
            // a CMS structured-data field, a review widget, or merchant copy a
            // theme templates into JSON-LD — is read as the page's price and
            // reaches the owner's dashboard as a measured figure.
            if (n.price === undefined || !ldTyped(n, LD_PRODUCT)) continue;
            const a = parseAmount(String(n.price));
            if (a === null) continue;
            if (seen !== null && a !== seen) { seen = null; break; }
            if (seen === null) {
              seen = a;
              // ISO-4217 is three letters. Anything else is not a currency,
              // and echoing it unbounded put an arbitrary host-page string into
              // the customer's stored event properties — or, past 16KB, made
              // ingest reject the whole payload so the conversion event
              // vanished silently.
              const c = String(n.priceCurrency || '').trim();
              if (/^[A-Z]{3}$/.test(c) && !currency) currency = c;
            }
          }
          amount = seen;
        }
        const declaredCur = el.closest && el.closest('[data-cvl-currency]');
        if (declaredCur) currency = declaredCur.getAttribute('data-cvl-currency') || currency;
        return amount === null ? null : { amount, ...(currency ? { currency } : {}) };
      } catch {
        return null;
      }
    }

    // S4: element_view impressions — opt-in via data-cvl-track[="label"].
    // IntersectionObserver fires once per element per route at ~50% visibility;
    // dedup resets on SPA nav; cap 50/route; no-op without the API.
    let viewObserver: IntersectionObserver | null = null;
    let viewSeen = new WeakSet<Element>();
    let viewCount = 0;
    function initElementView(): void {
      if (typeof IntersectionObserver === 'undefined') return;
      if (!viewObserver) {
        viewObserver = new IntersectionObserver((entries) => {
          for (const en of entries) {
            if (!en.isIntersecting || en.intersectionRatio < 0.5) continue;
            const el = en.target;
            if (viewSeen.has(el) || viewCount >= 50) continue;
            viewSeen.add(el);
            viewCount++;
            send('element_view', { label: el.getAttribute('data-cvl-track') || undefined, elements: chain(el), path: here() });
          }
        }, { threshold: 0.5 });
      }
      try {
        for (const el of Array.from(document.querySelectorAll('[data-cvl-track]'))) {
          if (!viewSeen.has(el)) viewObserver.observe(el);
        }
      } catch {
        /* swallow */
      }
    }
    function resetElementView(): void {
      viewSeen = new WeakSet<Element>();
      viewCount = 0;
      if (viewObserver) { viewObserver.disconnect(); initElementView(); }
    }

    // ---- clicks (autocapture + rageclick + dead-click + heatmap) ----
    /**
     * RAGECLICK — the written definition (CVL-336 B2).
     *
     * Fires when >= 3 clicks land inside a 30px box within a rolling 1s
     * window (>= 4 in a text-entry field, CVL-849: 3 there is select-all). The box anchors to the FIRST click of the burst (a drifting
     * chain along steppers/carousels must not rage), and ONE BURST IS ONE
     * EVENT: after firing, further clicks in the same box suppress until the
     * pointer leaves the box or a full 1s passes with no click. The pre-fix
     * counter reset on emit, so a 6-click burst fired twice — measured on
     * [removed when published: a note that named a real site or a private business detail]
     * One frustrated person is one signal, however long they hammer.
     */
    let rageTimes: number[] = [];
    let rageX = 0;
    let rageY = 0;
    let rageFired = false;
    function onClick(e: MouseEvent): void {
      try {
        // S9: resolve the real target through open shadow roots — event.target
        // is the shadow HOST, so composedPath()[0] is the actual control.
        // __cvlT: the boot shim resolved the shadow-DOM target at dispatch
        // time — composedPath() answers [] on a replayed event.
        const realTarget = ((e as MouseEvent & { __cvlT?: Element }).__cvlT as Element | undefined) ||
          (e.composedPath && (e.composedPath()[0] as Element)) || (e.target as Element | null);
        const target = interactive(realTarget);
        const now = Date.now();
        let raged = false;
        // BUG-39: Enter/Space activation and element.click() land at (0,0) —
        // inside the initial rage box. A held Enter auto-repeats into an instant
        // false rageclick that then SUPPRESSES the conversion autocapture. Skip
        // the rage machinery for keyboard clicks and take coords off the target.
        const kb = e.detail === 0 || (e.clientX === 0 && e.clientY === 0);
        // F1: where on which element, keyed the way the recorder keys it (heatmaps + replays).
        let at: Record<string, unknown> | undefined;
        // Computed by the heatmap lane (heatmap.js) where heatmaps are on; ponytail: a click
        // before that lane has loaded goes without one.
        try { const sp = (window as unknown as { __cvlSpot?: typeof Spot }).__cvlSpot; if (sp && realTarget && realTarget.nodeType === 1) at = sp(realTarget, e); } catch { /* never break the click */ }
        // CVL-849: a triple-click in a text field is the browser's select-all (select the old value, type a new one),
        // not frustration, so a text-entry field rages at the 4th click in the box; every other target at the 3rd.
        // `type` is 'textarea' on a textarea and the input's type on an input; buttons, checkboxes and the rest differ.
        const textEntry = /^(text|search|url|email|tel|password|number|textarea)$/.test((realTarget as HTMLInputElement | null)?.type as string);
        const inBox = !kb && Math.abs(e.clientX - rageX) < 30 && Math.abs(e.clientY - rageY) < 30;
        if (!kb) rageTimes = rageTimes.filter((t) => now - t < 1000);
        if (inBox) {
          if (rageTimes.length === 0) {
            rageFired = false; // 1s of quiet = a new burst
            // BUG-30: re-anchor to THIS burst's first click — the doc block
            // promises first-click anchoring; the stale anchor (init 0,0) split
            // real bursts and chained clicks ~59px apart into false ones.
            rageX = e.clientX;
            rageY = e.clientY;
          }
          rageTimes.push(now);
        } else if (!kb) {
          rageTimes = [now];
          rageX = e.clientX;
          rageY = e.clientY;
          rageFired = false;
        }
        if (!rageFired && rageTimes.length >= (textEntry ? 4 : 3)) {
          // CVL-388 (Pane 3's audit §3): the burst names the element hammered (the control, else the clicked node), as
          // autocapture would, so the to-do, the watch and the MCP say WHAT was raged at.
          const hit = target || (realTarget && realTarget.nodeType === 1 ? realTarget : null);
          send('rageclick', { x: e.clientX, y: e.clientY, path: here(), spot: at, ...(hit ? { elements: chain(hit) } : {}) });
          rageFired = true;
          raged = true;
        } else if (rageFired && inBox) {
          raged = true; // continued hammering — still one burst, still no autocapture dupes
        }
        if (raged) return; // suppress the duplicate autocapture on a rage click
        if (!target) {
          // S2 (CVL-144): the page ignored this click — the friction class
          // autocapture can't see (people clicking text that looks
          // actionable). Structural exclusions only, never content
          // heuristics: empty-space (html/body/document) never arms,
          // no-capture subtrees stay invisible, dedupe + route cap gate
          // arming itself.
          const el = realTarget;
          if (!el || !el.tagName) return;
          const t = el.tagName.toLowerCase();
          if (t === 'html' || t === 'body') return;
          // Text-entry fields respond by mutating .value (not observed DOM)
          // and a caret drop inside one never registers as a selection — so
          // arming would report every form-field click as dead. form_start
          // already measures field engagement.
          if (t === 'input' || t === 'textarea') return;
          if (togglesControl(el)) return;
          if (el.closest && el.closest(`[${NO_CAPTURE_ATTR}]`)) return;
          // Busy watcher first: a click that cannot arm must not consume the
          // element's one dedupe slot (else rapid frustrated clicking burns
          // targets with zero emissions).
          if (deadTimer || niSeen.has(el) || niCount >= NI_DEAD_CAP) return;
          niSeen.add(el);
          armDead(chain(el), false, 'dead_click', { spot: at });
          return;
        }
        const els = chain(target);
        let cx = e.clientX;
        let cy = e.clientY;
        if (kb) {
          try {
            const r = target.getBoundingClientRect();
            cx = r.left + r.width / 2;
            cy = r.top + r.height / 2;
          } catch { /* detached */ }
        }
        const props: Record<string, unknown> = {
          type: 'click',
          elements: els,
          path: here(),
          x_pct: window.innerWidth ? Math.round((cx / window.innerWidth) * 100) : 0,
          y_pct: window.innerHeight ? Math.round((cy / window.innerHeight) * 100) : 0,
          spot: at,
        };
        // Raw href (unscrubbed) for scheme detection — els[0].href is scrubbed.
        const rawHref = target.tagName.toLowerCase() === 'a' ? (target as HTMLAnchorElement).getAttribute('href') || '' : '';
        const href = els[0]!.href as string | undefined;
        // S1: contact-scheme CTAs (tel/mailto/sms/WhatsApp/Messenger) are the
        // lead-gen primary conversion — classify them for a dedicated event.
        // All five get one answer, from one place (CVL-305) — parsed, so a
        // lookalike host cannot borrow the classification by substring.
        const contactMethod = contactTarget(rawHref)?.method || '';
        if (href && !contactMethod) {
          try {
            const u = new URL(href, location.href);
            if (u.host && u.host !== location.host) props.outbound = true;
            if (FILE_EXT.test(u.pathname)) props.download = true;
          } catch {
            /* relative */
          }
        }
        // Cross-domain link decoration: append a v2 cvl_xid bundle (visitor +
        // session + first-touch + mint time) so the full attribution context
        // persists onto a configured partner domain (mutates the anchor
        // before navigation). Legacy receivers read the visitor id shape they
        // know; v2 receivers adopt the whole bundle.
        if (linkDomains.length) {
          try {
            const a = ((e.target as Element).closest ? (e.target as Element).closest('a') : null) as HTMLAnchorElement | null;
            if (a && a.href) {
              const u = new URL(a.href, location.href);
              if (linkDomains.includes(u.host.toLowerCase()) && !u.searchParams.has('cvl_xid')) {
                const bundle = JSON.stringify({ v: visitorId, s: getSessionId(), ft: FT, t: Date.now() });
                u.searchParams.set('cvl_xid', 'v2.' + btoa(bundle).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
                a.href = u.href;
              }
            }
          } catch {
            /* leave href untouched */
          }
        }
        // Dedicated events double the autocapture click so event_mappings can
        // target them as funnel stages. Exactly two rows per qualifying click —
        // the autocapture `click` (reports unchanged) and the dedicated key —
        // joined by a shared interaction_id. Precedence: contact > file >
        // outbound. Ecommerce (S2) is a separate signal that can co-occur.
        // A link that is both outbound AND a file classifies as file_download.
        const dedicated = contactMethod ? 'contact_click'
          : props.download ? 'file_download'
          : props.outbound ? 'outbound_click' : null;
        const ecom = doEcommerce ? classifyEcommerce(target) : null;
        if (dedicated || ecom) {
          const interactionId = uuid();
          props.interaction_id = interactionId;
          send('autocapture', props);
          if (dedicated) {
            const dp: Record<string, unknown> = { elements: els, path: here(), interaction_id: interactionId };
            if (contactMethod) dp.method = contactMethod; // raw value never sent (masked)
            else if (href) dp.href = href;
            send(dedicated, dp);
          }
          if (ecom) {
            const ep: Record<string, unknown> = { path: here(), interaction_id: interactionId, detector: ecom.detector };
            const value = scrapeValue(target);
            if (value !== null) ep.value = value.amount;
            if (value && value.currency) ep.currency = value.currency;
            send(ecom.key, ep);
          }
        } else {
          send('autocapture', props);
        }
        // Dead-click watches for a NON-response, but form controls respond by
        // toggling a property (checked / selected), not a DOM mutation the
        // observer can see — so arming for them guarantees a false dead_click.
        // Skip them; buttons/links/etc still arm. A click that classified into
        // a dedicated event (contact/outbound/file) is a RESPONSE — opening
        // WhatsApp in a new tab mutates nothing here, so arming would report
        // the conversion click as dead (CVL-141: 100% false positives on CTAs).
        const tgTag = target.tagName.toLowerCase();
        const tgType = (target as HTMLInputElement).type;
        const isFormControl = tgTag === 'select' || tgTag === 'textarea' ||
          (tgTag === 'input' && /^(checkbox|radio|range|color|file|date|time|datetime-local|month|week)$/.test(tgType)) ||
          togglesControl(target);
        // BUG-7: a same-host link opening a new tab (or a download attr) is an
        // ANSWERED click — the current page mutates nothing, so arming
        // guaranteed a false dead_click on every "size guide"-style link.
        const newTab = tgTag === 'a' && (
          (target.getAttribute('target') || '').toLowerCase() === '_blank' ||
          target.hasAttribute('download')
        );
        if (!isFormControl && !dedicated && !newTab) { if (!deadTimer) deadEl = target; armDead(els, true, 'dead_click', { spot: at }); }
      } catch {
        /* swallow */
      }
    }

    // ---- input change (the choice, never the value) ----
    function onChange(e: Event): void {
      try {
        const el = e.target as Element | null;
        if (!el) return;
        const tag = el.tagName.toLowerCase();
        if (tag !== 'select' && tag !== 'input') return;
        const type = (el as HTMLInputElement).type;
        if (tag === 'input' && !/^(checkbox|radio)$/.test(type)) return; // never text/etc values
        if (el.closest && el.closest(`[${NO_CAPTURE_ATTR}]`)) return;
        send('autocapture', { type: 'change', elements: chain(el), path: here() });
      } catch {
        /* swallow */
      }
    }

    // ---- forms (start + submit, metadata only) ----
    const startedForms = new WeakSet<HTMLFormElement>();
    // S3: forms that were started (focused) but not yet submitted — the
    // population form_abandon draws from on page/route leave.
    // `p`: the page the form was typed into (CVL-462 D31: a route change flushes it after the address moved on).
    let openForms: Array<{ form: HTMLFormElement; p: string; lastField: string; lastType: string; pressed?: number; other?: boolean }> = [];
    // Forms S1 (owner 2026-10-16): the form's markup, never a value, as words the server classifies once
    // per site (site_forms). A word that looks like an email, a phone number or a token is dropped.
    const SCRUB = /@|\d{3,}|[0-9a-f]{12,}|[\w-]{25,}|^(sk|pk|tok)_/i;
    const keep = (s: string | null | undefined, max = 32): string => (s && !SCRUB.test(s) ? s.toLowerCase().slice(0, max) : '');
    /** A button's words as the site wrote them (any language), without a number, an email or a token-like word. */
    const label = (x: HTMLElement): string => (x.textContent || (x as HTMLInputElement).value || '').split(/\s+/)
      .filter((s) => s && !/\d/.test(s) && !SCRUB.test(s)).join(' ').toLowerCase().slice(0, 32);
    function formDesc(form: HTMLFormElement): Record<string, unknown> {
      const els = Array.from(form.elements) as HTMLInputElement[];
      const button = (x: HTMLInputElement) => /^(submit|button|image|reset)$/.test(x.type);
      let a = '';
      let h = '';
      try {
        const u = new URL(form.getAttribute('action') || '', location.href);
        a = u.pathname.split('/').map((s) => (SCRUB.test(s) ? ':' : s)).join('/');
        if (u.host !== location.host) h = keep(u.host, 64);
      } catch { /* none */ }
      return {
        a: form.getAttribute('action') ? a : '',
        h,
        m: form.method === 'post' ? 'post' : 'get',
        w: [...new Set(`${form.id} ${form.className} ${form.getAttribute('name') || ''}`.split(/\s+/).map((s) => keep(s)).filter((s) => s.length > 1))].slice(0, 6),
        f: els.filter((x) => !button(x)).slice(0, 24).map((x) => `${x.type || x.tagName.toLowerCase()}:${keep(x.name)}:${keep(x.getAttribute('autocomplete'))}`),
        b: els.filter(button).slice(0, 3).map(label),
      };
    }
    /** FNV-1a over the description: the same form on every page has the same form_sig. */
    function sigOf(desc: unknown): string {
      let h = 0x811c9dc5;
      for (const c of JSON.stringify(desc)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
      return (h >>> 0).toString(16).padStart(8, '0');
    }
    function formMeta(form: HTMLFormElement): Record<string, unknown> {
      const desc = formDesc(form);
      // CVL-403 S1: the platform's own hidden words (Shopify form_type, contact[tags]) as name=value, scrubbed; never a
      // field a visitor types in, and not in form_sig, so a form keeps its fingerprint.
      const hv = (Array.from(form.elements) as HTMLInputElement[]).filter((x) => x.type === 'hidden' && /^(form_type|contact\[tags\])$/.test(x.name) && keep(x.value))
        .map((x) => `${x.name}=${keep(x.value)}`);
      const fields: string[] = [];
      for (const el of Array.from(form.elements).slice(0, 40)) {
        const t = (el as HTMLInputElement).type || el.tagName.toLowerCase();
        // S3: field_types is a strict allowlist — only {email, tel, search}
        // are recorded as themselves; every other type is 'other'. Never a value.
        fields.push(FIELD_TYPE_ALLOW.test(t) ? t : 'other');
      }
      return {
        form_id: form.id || undefined,
        form_name: form.getAttribute('name') || undefined,
        form_action: form.getAttribute('action') ? scrubUrl(form.getAttribute('action')!) : undefined,
        field_count: form.elements.length,
        field_types: fields,
        form_sig: sigOf(desc),
        form_desc: hv.length ? { ...desc, hv } : desc,
        path: here(),
      };
    }
    // S1: a press on a form's button. The form then leaving the page (a JavaScript send) is a send; a
    // press on Google/GitHub/Apple… sign-in anywhere means the person chose another way, never "left unsent".
    function onPress(e: Event): void {
      try {
        const b = (e.target as Element | null)?.closest?.('button,a,[role=button],input[type=submit],input[type=button]') as HTMLElement | null;
        if (!b) return;
        if (/\b(google|github|apple|microsoft|facebook|linkedin|sso)\b/i.test(b.textContent || '')) {
          for (const o of openForms) o.other = true;
          return;
        }
        const o = openForms.find((x) => x.form === formOf(b));
        if (!o) return;
        o.pressed = Date.now();
        for (const ms of [1500, 4000]) setTimeout(() => {
          if (openForms.includes(o) && (!o.form.isConnected || !o.form.getClientRects().length)) {
            openForms = openForms.filter((x) => x !== o);
            send('form_submit', { ...formMeta(o.form), sent_by: 'js' }, undefined, true);
          }
        }, ms);
      } catch {
        /* swallow */
      }
    }
    // D22 (2026-10-16): a form is STARTED when the person types or chooses something in it — not when
    // the cursor lands in a field (a sign-up popup puts it there by itself) and never on a picture or
    // button. An email sign-up box (one email field) is not a form; a Klaviyo form reports itself
    // through its own klaviyoForms events (onKlaviyo), so the form handlers leave it alone.
    // An ad pixel's own sending form (Meta's to /tr/, on the site or on facebook.com) is not a visitor's
    // [removed when published: a note that named a real site or a private business detail]
    const PIXEL_FORM = /^(?:https?:\/\/[^/]*facebook\.com)?\/tr\/?(?:[?#]|$)/i;
    function formOf(el: Element | null): HTMLFormElement | null {
      const form = el && el.closest ? el.closest('form') : null;
      return form && !form.closest(`[${NO_CAPTURE_ATTR}]`) && !/klaviyo-form/.test(form.className)
        && !PIXEL_FORM.test(form.getAttribute('action') || '') ? form : null;
    }
    /** One field you type in, and it takes an email: a newsletter box, not a form. */
    function signupBox(form: HTMLFormElement): boolean {
      const t = Array.from(form.elements).filter((x) => !/^(hidden|submit|button|image|checkbox|radio)$/.test((x as HTMLInputElement).type));
      // One email field AND says it is a newsletter: an account sign-up or "email me the report" is a form.
      // Hidden fields give name=value (Shopify's form_type=customer, contact[tags]=newsletter); never a typed value.
      return t.length === 1 && (t[0] as HTMLInputElement).type === 'email'
        && /newsletter|subscri|mailchimp|mc-embedded|klaviyo|omnisend|form_type=customer\b/i.test([form.id, form.className, form.getAttribute('action'),
          ...Array.from(form.elements, (x) => { const i = x as HTMLInputElement; return i.type === 'hidden' ? `${i.name}=${i.value}` : i.name; })].join(' '));
    }
    function onInput(e: Event): void {
      try {
        const el = e.target as HTMLInputElement;
        const form = formOf(el);
        if (!form || signupBox(form)) return;
        // Only fields fire 'input' (never a picture or button). S3: the last field typed in (NAME/type, never value), for form_abandon.
        openForms = openForms.filter((o) => o.form !== form);
        openForms.push({ form, p: location.pathname, lastField: el.name || el.type, lastType: FIELD_TYPE_ALLOW.test(el.type) ? el.type : 'other' });
        if (startedForms.has(form)) return;
        startedForms.add(form);
        send('form_start', formMeta(form));
      } catch {
        /* swallow */
      }
    }
    /** Klaviyo's own form events (window "klaviyoForms"): open → seen, close → closed, submit → joined. */
    function onKlaviyo(e: Event): void {
      const d = (e as CustomEvent).detail || {};
      const key = ({ open: 'signup_seen', close: 'signup_closed', submit: 'signup_joined' } as Record<string, string>)[d.type];
      if (key) send(key, { provider: 'klaviyo', form_id: d.formId, path: here() }, undefined, true);
    }
    function onSubmit(e: Event): void {
      try {
        const form = formOf(e.target as Element | null);
        if (!form) return;
        openForms = openForms.filter((o) => o.form !== form); // submitted → not abandoned
        // CVL-487: a submit the page let through answers the click that sent it, when that control is in this form. A
        // cancelled submit (a JS form) is answered only by what it changes, so the watcher keeps waiting.
        const el = deadEl;
        setTimeout(() => { if (!e.defaultPrevented && el === deadEl && form.contains(el)) disarmDead(); });
        // CVL-519 S2: the button that sent it (a cart form has several: add, buy now, an upsell), in its own words.
        // submitter is only ever a button of this form; none (a script's submit) leaves the key out of the JSON.
        const by = (e as SubmitEvent).submitter;
        // Reliable: a submit is a conversion moment, often at tab-close time.
        send(signupBox(form) ? 'signup_joined' : 'form_submit', { ...formMeta(form), button: by ? label(by) : undefined }, undefined, true);
      } catch {
        /* swallow */
      }
    }
    // S3: on page/route leave, any started-but-unsubmitted form is abandoned.
    function flushAbandonedForms(): void {
      for (const o of openForms) {
        try {
          if (o.other) continue; // signed in another way
          if (o.pressed && Date.now() - o.pressed < 10_000) send('form_submit', { ...formMeta(o.form), sent_by: 'press', __p: o.p });
          else send('form_abandon', { ...formMeta(o.form), last_field: o.lastField, last_field_type: o.lastType, __p: o.p });
        } catch {
          /* swallow */
        }
      }
      openForms = [];
    }

    // Copy/cut behavior signal — the EVENT + element only. No element text at
    // all (chain(el, false)): the copy target's own textContent IS what the
    // user copied from, so serializing it would leak clipboard-adjacent text.
    function onCopy(e: Event): void {
      try {
        const el = interactive(e.target as Element | null) || (e.target as Element | null);
        if (!el || (el.closest && el.closest(`[${NO_CAPTURE_ATTR}]`))) return;
        send('autocapture', { type: e.type, elements: chain(el, false), path: here() });
      } catch {
        /* swallow */
      }
    }

    // ---- native media (HTML5 <video>/<audio>) ----
    // Media events do not bubble, so the listener is capture-phase. Same event
    // keys as the YouTube/Vimeo path; `provider` is what separates them.
    function onMedia(e: Event): void {
      try {
        const el = e.target as (HTMLMediaElement & Element) | null;
        if (!el || !el.tagName || !/^(video|audio)$/i.test(el.tagName)) return;
        if (el.closest && el.closest(`[${NO_CAPTURE_ATTR}]`)) return;
        const k = e.type === 'play' ? 'video_play' : e.type === 'pause' ? 'video_pause' : 'video_end';
        const p: Record<string, unknown> = { provider: 'html5', path: here() };
        const src = el.currentSrc || el.getAttribute('src') || '';
        if (src) p.video_id = scrubUrl(src).split('/').pop()!.slice(0, 40);
        if (typeof el.currentTime === 'number') p.position_sec = Math.round(el.currentTime);
        if (typeof el.duration === 'number' && Number.isFinite(el.duration)) p.duration_sec = Math.round(el.duration);
        send(k, p);
      } catch {
        /* swallow */
      }
    }
    // Vimeo only emits events to the parent after an explicit per-event
    // subscription, so every player on the route has to be asked. Best-effort,
    // exactly like the YouTube path's enablejsapi requirement.
    // BUG-25: one fire-and-forget postMessage at tag init raced the iframe
    // load (usually losing — the tag runs deferred, the player is still
    // navigating) and was never re-sent on SPA routes: Vimeo engagement read
    // zero while YouTube reported fine. Subscribe now AND on each iframe's
    // load; re-run per route.
    const vimeoSubbed = new WeakSet<Element>();
    function vimeoSub(f: Element): void {
      const w = (f as HTMLIFrameElement).contentWindow;
      if (!w) return;
      for (const ev of ['play', 'pause', 'ended']) {
        w.postMessage(JSON.stringify({ method: 'addEventListener', value: ev }), VIMEO_ORIGIN);
      }
    }
    function vimeoInit(): void {
      try {
        for (const f of Array.from(document.querySelectorAll('iframe[src*="player.vimeo.com"]'))) {
          vimeoSub(f);
          if (!vimeoSubbed.has(f)) {
            vimeoSubbed.add(f);
            f.addEventListener('load', () => { try { vimeoSub(f); } catch { /* refused */ } });
          }
        }
      } catch {
        /* no player / cross-origin refusal */
      }
    }

    // ---- scroll depth ----
    const milestones = [25, 50, 75, 90, 100];
    function measureScroll(): void {
      scrollScheduled = false;
      try {
        const doc = document.documentElement;
        const scrollable = doc.scrollHeight - window.innerHeight;
        // BUG-28: a page that fits the viewport is 100% consumed, not 0% —
        // the old return recorded full consumption as zero engagement
        // (GA4/Plausible both treat non-scrollable as fully scrolled). The
        // pageleave row carries the corrected max; milestone EVENTS stay
        // reserved for pages that can actually scroll. scrollHeight 0 is a
        // synthetic/empty document, not a short page — real engines floor
        // scrollHeight at the viewport height.
        if (scrollable <= 0) {
          if (doc.scrollHeight > 0 && maxScroll < 100) {
            maxScroll = 100;
            hitMilestones = milestones.length;
          }
          return;
        }
        const pct = Math.min(100, Math.round(((window.scrollY || doc.scrollTop) / scrollable) * 100));
        if (pct > maxScroll) maxScroll = pct;
        for (let i = hitMilestones; i < milestones.length; i++) {
          if (pct >= milestones[i]!) {
            send('scroll', { depth: milestones[i], path: here() });
            hitMilestones = i + 1;
          } else break;
        }
      } catch {
        /* swallow */
      }
    }
    function onScroll(): void {
      if (scrollScheduled) return;
      scrollScheduled = true;
      (window.requestAnimationFrame || setTimeout)(measureScroll);
    }

    // ---- web vitals ----
    function observe(type: string, cb: (e: PerformanceEntry[]) => void, extra?: Record<string, unknown>): void {
      try {
        new PerformanceObserver((list) => cb(list.getEntries())).observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
      } catch {
        /* unsupported */
      }
    }
    // Main-thread blocking: the "why does this feel slow" signal INP alone
    // does not explain (INP only counts interactions that actually happened).
    let longTasks = 0;
    let longTaskMs = 0;
    /** One-shot resource-timing roll-up. Counts and totals only — no waterfall. */
    function resourceSummary(): Record<string, unknown> {
      try {
        const rs = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
        let bytes = 0;
        let slowest = 0;
        for (const r of rs) {
          bytes += r.transferSize || 0;
          if (r.duration > slowest) slowest = r.duration;
        }
        return { resource_count: rs.length, resource_bytes: bytes, slowest_resource_ms: Math.round(slowest) };
      } catch {
        return {};
      }
    }
    /**
     * WEB VITALS — the attribution model, written down (CVL-336 B3).
     *
     * INP: per-interaction MAX duration keyed by interactionId (entries with
     * no interactionId — hover/mouseover — never count), durationThreshold
     * 40ms as in the web-vitals reference library, percentile pick = worst
     * interaction stepping down one per 50 total interactions
     * (performance.interactionCount where exposed). Reported ONCE per page
     * load, on the final flush (pagehide / tab hidden), never on unload
     * alone. This is the CrUX model; a tag reporting mean-or-max-over-events
     * is the one that is wrong.
     *
     * CLS: max session window (reset on >1s gap or >5s span), hadRecentInput
     * excluded, reported at flush, 4 decimal places. The benchmark's "26x vs
     * PostHog" (0.003 vs 0.000116) was ratio optics at zero: our previous
     * 3dp rounding quantized every non-zero shift to >=0.001 while PostHog
     * reports raw floats — both numbers say "no shift that matters" against
     * the 0.1 threshold. 4dp keeps small values honest without pretending
     * float precision is signal.
     *
     * The INP population gap vs PostHog (132ms vs 48ms p75) is coverage, not
     * model: we attach vitals to 91% of loads against their 43%, and the
     * loads they miss skew interaction-poor. Event timing is Chromium-only,
     * so on this mobile-Safari-heavy store both tags measure the same
     * Chromium minority — the smaller sample reads lower. The model above is
     * the spec's; we keep it.
     */
    function initVitals(): void {
      // CVL-359: on a Chrome prerendered load, time zero predates activation —
      // TTFB/FCP/LCP read inflated by however long the page sat prerendering.
      // Subtract activationStart (the web-vitals reference library's own
      // adjustment, Umami's initPerformance), clamped at 0. When
      // activationStart is 0 or absent every value is byte-identical to
      // before. INP and CLS are activation-independent and untouched — this
      // sentence extends the B3 model block above, which stays the whole
      // truth of what the vitals mean.
      let activationOffset = 0;
      try {
        const nav0 = performance.getEntriesByType('navigation')[0] as (PerformanceNavigationTiming & { activationStart?: number }) | undefined;
        activationOffset = (nav0 && nav0.activationStart) || 0;
      } catch { /* no navigation timing = no adjustment */ }
      const activated = (ms: number): number => Math.max(0, Math.round(ms - activationOffset));
      observe('longtask', (es) => { for (const e of es) { longTasks++; longTaskMs += Math.round(e.duration); } });
      // CVL-716(b): web-vitals' firstHiddenTime rule. A paint after the tab was first hidden is not one its reader waited
      // [removed when published: a note that named a real site or a private business detail]
      // FCP stop there. A prerendering page is hidden but not yet the reader's: its own rule (activationOffset) applies.
      let firstHidden = document.visibilityState === 'hidden' && !(document as Document & { prerendering?: boolean }).prerendering ? 0 : Infinity;
      addEventListener('visibilitychange', (e) => { if (document.visibilityState === 'hidden' && firstHidden === Infinity) firstHidden = e.timeStamp; }, true);
      observe('largest-contentful-paint', (es) => { const e = es[es.length - 1]!; if (e.startTime < firstHidden) vitals.lcp = activated(e.startTime); });
      observe('paint', (es) => { for (const e of es) if (e.name === 'first-contentful-paint' && e.startTime < firstHidden) vitals.fcp = activated(e.startTime); });
      // CLS per spec: max session window (reset on >1s gap or >5s span), not a
      // naive cumulative sum (which overstates on long-lived / SPA pages).
      let clsCur = 0, clsFirst = 0, clsPrev = 0;
      // BUG-29: a shift-free page reports cls 0 explicitly — vitals.cls was
      // only ever assigned when a shift occurred, so stable pages vanished
      // from the CLS distribution. supportedEntryTypes, NOT a probe:
      // observe() with an unknown type warns and returns per spec, it does
      // not throw — a try/catch probe made Safari/Firefox (no layout-shift
      // support) report a measured-looking 0 they cannot measure.
      try {
        if (
          typeof PerformanceObserver !== 'undefined' &&
          PerformanceObserver.supportedEntryTypes &&
          PerformanceObserver.supportedEntryTypes.indexOf('layout-shift') !== -1 &&
          vitals.cls === undefined
        ) vitals.cls = 0;
      } catch { /* unsupported: report nothing, as before */ }
      observe('layout-shift', (es) => {
        for (const e of es) {
          const s = e as PerformanceEntry & { value: number; hadRecentInput: boolean };
          if (s.hadRecentInput) continue;
          const t = e.startTime;
          if (clsCur && (t - clsPrev > 1000 || t - clsFirst > 5000)) { clsCur = 0; clsFirst = t; }
          if (!clsCur) clsFirst = t;
          clsCur += s.value; clsPrev = t;
          if (clsCur > (vitals.cls || 0)) vitals.cls = Math.round(clsCur * 10000) / 10000;
        }
      });
      // INP per spec (CVL-142): only real interactions count (interactionId
      // > 0 — hover/mouseover entries carry none and used to inflate INP
      // 2-4.6x), grouped per interaction at max duration. durationThreshold
      // 40 matches the web-vitals reference library. The percentile pick
      // happens at flush (computeInp).
      observe('event', (es) => {
        for (const e of es) {
          const pe = e as PerformanceEntry & { duration: number; interactionId?: number };
          if (!pe.interactionId) continue;
          const d = Math.round(pe.duration);
          if (d > (inpById.get(pe.interactionId) || 0)) inpById.set(pe.interactionId, d);
        }
      }, { durationThreshold: 40 });
      try {
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
        if (nav) vitals.ttfb = activated(nav.responseStart);
      } catch {
        /* none */
      }
    }

    // ---- exceptions (Sentry-style: structured frames + recursive cause chain) ----
    const seenErrors = new Set<string>();
    let errorCount = 0;
    let capturing = false;
    interface Frame { fn: string; file: string; line: number; col: number; in_app: boolean }
    interface ExcValue { type: string; value: string; frames: Frame[]; cause?: ExcValue; errors?: ExcValue[] }
    const URL_LIKE = /^(https?|file|chrome-extension):/;
    /**
     * OBS-13 — the ONE definition of "this frame is the site's own code".
     *
     * `in_app` is not decoration. `packages/db/src/errors.ts` reads
     * `frames.find(f => f.in_app)` in SQL, `ERRORS_SQL` rolls it up per issue,
     * and the Errors page splits its whole table on the result: false is filed
     * under "browser extension — not your site", anything else is presented to
     * the owner as their code. So this predicate is the claim, and it has to be
     * made on evidence. A location that is not a URL, or is a URL on somebody
     * else's origin, is not evidence of the site's code — it is evidence of
     * nothing, and "we do not know" must never be written as "yours".
     */
    function ownOrigin(loc: string): boolean {
      return URL_LIKE.test(loc) && loc.indexOf(location.origin) === 0;
    }
    // Parse a raw JS stack string into structured frames (Chrome + Firefox forms).
    function parseFrames(stack?: string): Frame[] {
      const frames: Frame[] = [];
      if (!stack || typeof stack !== 'string') return frames;
      for (let line of stack.split('\n')) {
        // CVL-400 row 4 review 4: frames are parsed from the cleaned line, so a file path can carry
        // no email, query or secret into exception.frames either.
        line = redact(line);
        // Chrome: "at fn (loc:line:col)" / "at loc:line:col" / "at <anonymous>:line:col"
        let m = line.match(/^\s*at (?:(.+?) )?\(?([^\s()]+?):(\d+):(\d+)\)?\s*$/);
        // Firefox/Safari: "fn@loc:line:col"
        if (!m) m = line.match(/^\s*(.*?)@([^\s()]+?):(\d+):(\d+)\s*$/);
        if (m) {
          const loc = m[2]!;
          const isUrl = URL_LIKE.test(loc);
          frames.push({
            fn: (m[1] || '?').trim() || '?',
            file: isUrl ? scrubUrl(loc) : loc,
            line: +m[3]!, col: +m[4]!,
            in_app: ownOrigin(loc), // own-origin frame
          });
          if (frames.length >= 30) break;
        }
      }
      return frames;
    }
    // Build the exception value, recursing through error.cause (LinkedErrors)
    // and AggregateError.errors[].
    /**
     * CVL-400 TRK-131: host text (console crumbs, exception messages, every stack line) can name a
     * person or carry a secret. Review 6 (Orchestrator ruling): a SEGMENT scrub that judges whole
     * segments and never cuts inside one — no bounded quantifier can start mid-run and leak a prefix.
     * 1. Every URL (any scheme) loses its userinfo, then its query and fragment (a trailing :line:col
     *    and ")" kept); a schemeless "?…" runs to the next space and becomes ▢.
     * 2. The text is split on whitespace, quotes, brackets, commas and / ? # & = : ; (kept, so it
     *    reassembles); "." "+" "-" are not separators, so a joined run like a.b-c is one segment.
     * 3. Each segment is judged WHOLE and goes ▢ if it holds an email (a dotted domain, so a Firefox
     *    frame's fn@https is not one), is 24+ chars with letters AND digits, starts sk_/pk_/rk_/whsec_/
     *    eyJ/AKIA/ASIA, or holds 7+ digits. Review 7: a :line:col is exempt only at 6 digits or fewer —
     *    which every digit run is already, so there is no exemption code (app.js:1:4111111111111111 goes
     *    ▢, and a frame with a 7+ digit column is dropped). A segment holding @ right after a "word:"
     *    is userinfo without a dotted host (connect admin:hunter2@db) and goes ▢.
     * 4. A segment ENDING in a key word (pass, pwd, passwd, password, passphrase, passcode, token, secret,
     *    auth, authorization, cookie, session, sessionid, or api/access/secret/private/token/pass + key)
     *    ▢s the value after its = or : (whitespace, quotes and opening brackets skipped before it; review 7:
     *    once past the = or :, ANY separator is skipped, so password=#x, password==x, password=,x all ▢),
     *    on through = : / ? # but not past a space, quote, bracket, comma, & or ;. A Bearer/Basic/token
     *    scheme value also ▢s the credential after it, and review 7: a bare Bearer/Basic anywhere does
     *    too when the token after it is credential-shaped (CRED), so "Basic plan" and "Basic WordPress" stay.
     *    "session: 3 pages" stays: a session's number value of up to 6 digits is allowed (review 7;
     *    sessionid's never is). author:, tokens:, passport:, secretary: are not key words.
     * 5. Then the phone rule: a digit run broken by whitespace (tab and NBSP included, review 7), dots,
     *    dashes or parens (+1 (555) 123-4567) goes ▢; a plain digit run was already judged by its segment.
     * Review 7 / #1473: U+200B–U+200D, U+00AD, the other invisibles (U+034F, U+115F/U+1160, U+180E,
     * U+2060–U+2064, U+3164, U+FEFF, U+FFA0) and the bidi/format marks (U+200E/F, U+061C, U+202A–U+202E,
     * U+2065–U+2069, U+FFF9–U+FFFB) are stripped first, so none can split a key, email or number. Then
     * Arabic-Indic, extended Arabic-Indic and fullwidth digits are read as ASCII (code & 15, as scrubText),
     * so every digit rule below sees them (the crumb is debug text: its digits may come back as ASCII).
     * scrub() caps the input at 4,000 chars first (the host may log megabytes); callers cut to
     * 200/500 AFTER, so no secret is split by the cut they ship. Each step is one linear pass.
     * Known gaps, accepted (review 7 ruling: the threat is a site's own accidental PII, not an attacker
     * obfuscating a secret; each has a test pinning it):
     *  - a long secret split by / ? # & : ; , into pieces under 24 chars ships those pieces;
     *  - a key word split by / or a tab (pass/word=x, pass<TAB>word=x) is no key, so its value ships;
     *  - a bundle content-hash name 24+ long with digits (main.a1b2…chunk.js) goes ▢ in stacks like any
     *    joined run — a readability cost, not a leak. jane@corp (no dot, no "word:" before it) is not
     *    an email.
     */
    const KEY = /(pass(wd|word|phrase|code)?|pwd|token|secret|auth(orization)?|cookie|session(id)?|(api|access|secret|private|token|pass)[_-]?key)$/i;
    /** Review 7: credential-shaped = 8+ of [A-Za-z0-9._~+/=-] (the caller's match) with a digit, an "=" or
     *  16+ chars (so "Basic WordPress" stays; a short unpadded digit-free base64 like dXNlcjpwYXNz ships — accepted). */
    const CRED = /\d|=|.{16}/;
    function redact(s: string): string {
      // Review 7: a bare Bearer/Basic masks only a credential-shaped token after it (see CRED), so
      // "Basic plan" and "Bearer of news" stay.
      const t = s.replace(/[\u00ad\u034f\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\u3164\ufeff\uffa0\ufff9-\ufffb]/g, '')
        .replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (c) => '' + (c.charCodeAt(0) & 15)).replace(/\b((?:bearer|basic)\s+)([\w.~+\/=-]{8,})/gi, (m, a, c) => CRED.test(c) ? a + '▢' : m)
        .replace(/[\w+.-]+(:\/\/\S+)?|\?\S+/g, (m, u) => {
        if (u) m = m.replace(/\/\/[^\/\s?#]*@/, '//');
        const q = u || m[0] == '?' ? m.search(/[?#]/) : -1;
        return q < 0 ? m : m.slice(0, q) + (u ? '' : '▢') + m.slice(q).match(/(:\d+:\d+)?\)?$/)![0];
      }).split(/([\s"'`()[\]{}<>,\/?#&=:;])/);
      let k = 0; // 1 key seen, 2 after its = or :, 3 after a scheme word, 4 inside the value
      let ses = false;
      for (let i = 0; i < t.length; i++) {
        const g = t[i]!;
        if (i & 1) {
          k = k > 3 ? (/[=:\/?#]/.test(g) ? 4 : 0) : k == 2 || k == 1 && /[=:]/.test(g) ? 2 : k && /[\s"'`([{<]/.test(g) ? k : 0;
        } else if (g) {
          if (k > 1) {
            if (k == 2 && ses && /^\d{1,6}$/.test(g)) k = 0;
            else t[i] = '▢', k = k == 2 && /^(bearer|basic|token)$/i.test(g) ? 3 : 4;
            continue;
          }
          k = KEY.test(g) ? (ses = /session$/i.test(g), 1) : 0;
          if (/[\w.+-]@[\w-]+\.\w/.test(g) || t[i - 1] == ':' && t[i - 2] && /.@/.test(g) || g.length > 23 && /\d/.test(g) && /[a-z]/i.test(g)
            || /^([spr]k_|whsec_|eyJ|A[KS]IA).{10}/i.test(g) || /\d{7}/.test(g)) t[i] = '▢';
        }
      }
      return t.join('').replace(/\+?\d[\d\s().-]{5,}\d/g, (m) => /^\d+$/.test(m) ? m : '▢');
    }
    function scrub(s: string): string {
      return redact(s.slice(0, 4000));
    }
    function excValue(err: unknown, depth: number): ExcValue {
      const e = err as { name?: string; message?: string; stack?: string; cause?: unknown; errors?: unknown[] } | undefined;
      const v: ExcValue = {
        type: (e && e.name) || 'Error',
        value: scrub(String((e && e.message) || err || '')).slice(0, 500),
        frames: parseFrames(e && e.stack),
      };
      if (e && e.cause && depth < 5) v.cause = excValue(e.cause, depth + 1);
      if (e && Array.isArray(e.errors) && depth < 5) v.errors = e.errors.slice(0, 5).map((x) => excValue(x, depth + 1));
      return v;
    }
    /**
     * CVL-253 — browser artifacts, named one by one.
     *
     * Measured on production 2026-08-19: of 153 exceptions, 74 were not the
     * customer's page failing. The top entry alone — `_AutofillCallbackHandler`,
     * 38 of them — is iOS reaching for a native bridge that only exists inside
     * an app's WebView, and it fires whatever the page does.
     *
     * NOTHING IS DROPPED. The event is still sent, still stored, still counted.
     * All this does is stamp what the tag already knows, so a report can say
     * "excluding known browser artifacts" and mean something specific instead
     * of every reader re-deriving it from a message string, differently.
     *
     * ONE ENTRY PER SIGNATURE, each naming the browser and why it is not the
     * page's fault. Never a regex over "looks like noise": a heuristic that
     * silently swallows a real error is worse than the noise it removes, and
     * this list is meant to be argued with line by line.
     */
    const ARTIFACT_SIGNATURES: Array<{ name: string; test: (m: string) => boolean }> = [
      {
        // iOS WebView only. Safari's autofill bridge is absent inside in-app
        // browsers (Instagram, Facebook, TikTok), and the injected script that
        // expects it throws on every page load.
        name: 'ios_autofill_callback',
        test: (m) => m.indexOf('_AutofillCallbackHandler') !== -1,
      },
      {
        // Same family: a page inside an in-app browser reaching for
        // `window.webkit.messageHandlers`, which the host app did not inject.
        name: 'webkit_message_handlers',
        test: (m) => m.indexOf('window.webkit.messageHandlers') !== -1 || m.indexOf("'window.webkit.messa") !== -1,
      },
      {
        // Spec-mandated notice that an observer rescheduled its callback. Every
        // large site emits it; no person ever experiences it. Chrome reports it
        // through window.onerror, which is why it arrives here at all.
        name: 'resize_observer_loop',
        test: (m) => m.indexOf('ResizeObserver loop') !== -1,
      },
      // CVL-353 — grown from Sentry's curated ignore list: third-party
      // scripts fighting over globals. Message forms are Sentry's, verbatim.
      {
        // Two GPT tags on one page — the second cannot redefine the global.
        name: 'googletag_redefine',
        test: (m) => m.indexOf('redefine property: googletag') !== -1,
      },
      {
        // An iOS ad-SDK global the page references after the SDK is gone.
        name: 'gmo_variable',
        test: (m) => m.indexOf("Can't find variable: gmo") !== -1,
      },
      {
        // Two wallet extensions racing to own window.solana.
        name: 'solana_redefine',
        test: (m) => m.indexOf('redefine property: solana') !== -1,
      },
      {
        // GTM consent stub called before the container defines it.
        name: 'gtm_get_restrictions',
        test: (m) => m.indexOf("reading 'getRestrictions'") !== -1,
      },
    ];

    /** The signature this message matches, or undefined. First match wins. */
    function artifactClass(message: string): string | undefined {
      for (const sig of ARTIFACT_SIGNATURES) {
        try {
          if (sig.test(message)) return sig.name;
        } catch {
          /* a broken signature must never cost the error report */
        }
      }
      return undefined;
    }

    function captureError(kind: string, message: string, source?: string, lineno?: number, colno?: number, err?: unknown, handled?: boolean, level?: string): void {
      if (capturing || errorCount >= MAX_ERRORS_PER_PAGE) return;
      const msg = scrub(message || '').slice(0, 500);
      if (!msg || msg === 'Script error.') return; // opaque cross-origin — no signal
      const fp = kind + '|' + msg + '|' + (source || '') + '|' + (lineno || '');
      if (seenErrors.has(fp)) return;
      seenErrors.add(fp);
      errorCount++;
      capturing = true;
      try {
        const stack = (err as { stack?: string } | undefined)?.stack;
        const exception = err
          ? excValue(err, 0)
          // OBS-13 — `in_app` was `true` here whatever the source was, so every
          // throw with no parsed stack (a minified CDN widget, an extension's
          // content script) was ASSERTED to the owner as their own code. Same
          // own-origin test parseFrames applies to a real frame; with a single
          // frame the top-frame pick is unchanged either way, so no stored
          // issue's culprit or fingerprint moves.
          : { type: 'Error', value: msg, frames: source ? [{ fn: '?', file: scrubUrl(source), line: lineno || 0, col: colno || 0, in_app: ownOrigin(source) }] : [] };
        const dc = deviceContext();
        send('exception', {
          kind, message: msg, source: source ? scrubUrl(source) : undefined,
          lineno, colno,
          // BUG-18: stack frame locations carry the full page URL, query string
          // included — scrub it like every sibling field on this payload.
          // CVL-400 row 4: V8's stack opens with "Name: message" — the raw message. Review 4: every
          // line, frames included, goes through redact() (URL strip, then the segment scrub).
          stack: stack ? String(stack).slice(0, MAX_STACK).split('\n').map(redact).join('\n') : undefined,
          exception,
          mechanism: { type: kind === 'error' ? 'onerror' : kind === 'unhandledrejection' ? 'onunhandledrejection' : 'generic', handled: !!handled },
          level: level || 'error',
          // CVL-253. Absent when nothing matched — an absent key is "we did not
          // recognise this", which is a different statement from "this is real"
          // and must not be written as `false`.
          browser_artifact: artifactClass(msg),
          browser: dc.browser, browser_version: dc.browser_version, os: dc.os, device_type: dc.device_type,
          path: here(), url: scrubUrl(location.href), release, breadcrumbs: breadcrumbs.slice(),
        }, undefined, true); // reliable: route errors through fetch+retry+queue, never a lossy beacon
      } catch {
        /* swallow */
      }
      capturing = false;
    }

    // ---- public API ----
    // track() is the conversion API — reliable path (fetch + retry + queue),
    // never the fire-and-forget beacon: a purchase must be at least as
    // durable as a crash report.
    function track(eventKey: string, properties?: Record<string, unknown>): void {
      // S8: caller props are cycle/BigInt-safe cloned + capped so a bad or
      // oversized property never silently erases the conversion.
      // CVL-462 D31: a site's own event is the page it was called on (`__p` wins over any path it passes).
      send(eventKey, { ...sanitizeTrackProps(properties ?? {}), __p: location.pathname }, undefined, true);
    }
    // identify(id, traits?): an id containing '@' is an email (normalized,
    // pre-S8 behavior); anything else is the customer's own user id, sent as
    // external_id. Empty/non-string ids still silently no-op.
    function identify(id: string, traits?: Record<string, unknown>): void {
      try {
        if (typeof id !== 'string') return;
        const trimmed = id.trim();
        if (!trimmed) return;
        const cleanTraits =
          traits && typeof traits === 'object' && !Array.isArray(traits) ? traits : undefined;
        const identity: SendIdentity =
          trimmed.indexOf('@') !== -1
            ? { email: trimmed.toLowerCase(), traits: cleanTraits }
            : { external_id: trimmed.slice(0, 255), traits: cleanTraits };
        send('identify', { first_touch: FT }, identity, true);
      } catch {
        /* swallow */
      }
    }
    // Manual error API — how caught/handled errors actually get logged (parity
    // with Sentry.captureException / captureMessage). handled=true mechanism.
    function captureException(err: unknown, opts?: { level?: string }): void {
      try {
        const e = err as { message?: string } | undefined;
        captureError('exception', (e && e.message) || String(err), undefined, undefined, undefined, err, true, opts && opts.level);
      } catch {
        /* swallow */
      }
    }
    function captureMessage(message: string, level?: string): void {
      try {
        if (typeof message !== 'string' || !message) return;
        captureError('message', message, undefined, undefined, undefined, undefined, true, level || 'info');
      } catch {
        /* swallow */
      }
    }
    (window as TrackerWindow).convertlyft = { track, identify, captureException, captureMessage };

    // Both lanes live in `lanes.ts`: separate artifacts, and the visual gate
    // now reads the workspace switch as well as the tag attribute (CVL-317).
    // BUG-20: the lanes report the configured pattern, not the concrete path.
    const laneOpts = { script, scriptOrigin, workspaceKey, sessionId: getSessionId, visitorId, maskPath, skip: skipPatterns.length ? skipped : undefined };
    let laneStore: ConfigStore | null = null;
    try {
      laneStore = localStorage;
    } catch {
      /* storage denied — the lane just pays for its lookup each pageview */
    }
    // E2: replay is on from the server (the baked switch, else the config
    // endpoint); the lane decides, and an unrecorded visitor downloads nothing.
    // CVL-388: `rec` (the serve route bakes it for a recording site) starts the recorder with the page.
    startReplayLane(laneOpts, laneStore, bakedBool('replay'), bakedBool('rec') === true);
    // QA-105: the attribute decides when present; without it the workspace's Settings switch does.
    startHeatmapLane(laneOpts, laneStore);

    // ---- wire up ----
    pageview();
    // BUG-28: measure once at settle — a non-scrollable page never fires a
    // scroll event, so the 100% read above was unreachable without this.
    setTimeout(measureScroll, 0);
    initElementView(); // S4: observe any [data-cvl-track] elements
    flushQueue(); // replay any events persisted from a previous offline session
    addEventListener('online', flushQueue);
    addEventListener('pagehide', persistPending); // scheduled retries survive tab close
    // CVL-356: the batch buffer leaves on pagehide/hidden — plain JSON with
    // keepalive (compression is async; unload paths cannot await).
    // CVL-487: leaving answers the click that led there (disarmDead); without it a timer armed before the leave
    // fired its dead_click afterwards.
    addEventListener('pagehide', () => { disarmDead(); flushBatch(true); });
    addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { disarmDead(); flushBatch(true); }
    });
    hookHistory('pushState');
    hookHistory('replaceState');
    addEventListener('popstate', onRouteMaybeChanged);
    addEventListener('hashchange', onRouteMaybeChanged);
    addEventListener('pageshow', (e) => {
      if ((e as PageTransitionEvent).persisted) {
        resetPage();
        // BUG-10: clear the measured values too — resetting only vitalsSent
        // re-sent the ORIGINAL load's LCP/FCP/TTFB verbatim on the next flush,
        // one duplicate CWV row per restore; and inpSent stayed true, so the
        // restored page's interactions were silently dropped. Neither number
        // is re-measurable after restore: report neither.
        for (const k of Object.keys(vitals)) delete vitals[k];
        longTasks = 0;
        longTaskMs = 0;
        inpById.clear();
        vitalsSent = false;
        inpSent = false;
        // BUG-26: the restore counts as a pageview (B4) but kept the previous
        // visit's spent frustration/impression budgets — back/forward traffic
        // under-reported dead clicks, swipes and element_views against a
        // denominator the restore itself inflates. Same resets as SPA nav.
        resetElementView();
        resetNonInteractiveDead();
        resetDeadSwipe();
        pageview(true);
      }
    });

    if (doAutocapture) {
      addEventListener('click', onClick, true);
      // dead_swipe (CVL-336 B5): touch events only — see the written
      // definition beside the watcher. Passive: the tracker never blocks a
      // gesture the way it never blocks a click.
      addEventListener('touchstart', onTouchStart as EventListener, { capture: true, passive: true });
      addEventListener('touchend', onTouchEnd as EventListener, { capture: true, passive: true });
      addEventListener('change', onChange, true);
      addEventListener('submit', onSubmit, true);
      addEventListener('click', onPress, true);
      // ponytail: 'input' is not in the boot drain — typing before the tag loads is not a start.
      addEventListener('input', onInput, true);
      addEventListener('klaviyoForms', onKlaviyo);
      addEventListener('copy', onCopy, true);
      addEventListener('cut', onCopy, true);
      addEventListener('scroll', onScroll, { passive: true });
      // Media events do not bubble — capture phase, on window.
      for (const t of ['play', 'pause', 'ended']) addEventListener(t, onMedia, true);
      vimeoInit();
      // Embedded YouTube engagement (best-effort; requires enablejsapi embeds).
      // Origin is an EXACT allowlist match — an unanchored substring check
      // would let any "youtube.com.evil.tld" frame inject video events.
      addEventListener('message', onFrameMessage);
    }
    function onFrameMessage(e: Event): void {
        try {
          const me = e as MessageEvent;
          const origin = String(me.origin);
          if (typeof me.data !== 'string') return;
          const isVimeo = origin === VIMEO_ORIGIN;
          if (
            !isVimeo &&
            origin !== 'https://www.youtube.com' && origin !== 'https://www.youtube-nocookie.com'
          ) return;
          if (isVimeo) {
            const vd = JSON.parse(me.data) as { event?: string; data?: { seconds?: number } };
            const vk = vd.event === 'play' ? 'video_play'
              : vd.event === 'pause' ? 'video_pause'
              : vd.event === 'ended' ? 'video_end' : '';
            if (!vk) return;
            const vpp: Record<string, unknown> = { provider: 'vimeo', path: here() };
            const secs = vd.data && vd.data.seconds;
            if (typeof secs === 'number') vpp.position_sec = Math.round(secs);
            send(vk, vpp);
            return;
          }
          const d = JSON.parse(me.data) as { event?: string; info?: number | { videoData?: { video_id?: string }; currentTime?: number } };
          if (d && d.event === 'onStateChange') {
            // info is a state number on onStateChange; richer YT builds send an
            // object with videoData/currentTime — capture id + position when present.
            const state = typeof d.info === 'number' ? d.info : undefined;
            const k = state === 1 ? 'video_play' : state === 0 ? 'video_end' : state === 2 ? 'video_pause' : '';
            if (k) {
              const info = d.info as { videoData?: { video_id?: string }; currentTime?: number } | undefined;
              const vp: Record<string, unknown> = { provider: 'youtube', path: here() };
              const vid = info && info.videoData && info.videoData.video_id;
              if (vid) vp.video_id = String(vid).slice(0, 40);
              if (info && typeof info.currentTime === 'number') vp.position_sec = Math.round(info.currentTime);
              send(k, vp);
            }
          }
        } catch {
          /* not a YT state message */
        }
    }
    if (doWebVitals) initVitals();
    if (doWebVitals || doPageleave) {
      addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          activeMs += Date.now() - activeSince; // close the visible segment
          flushPage(undefined, true);
        } else {
          activeSince = Date.now(); // resume timing
          pageFlushed = false; // allow a later flush to report cumulative engagement
        }
      });
      addEventListener('pagehide', () => {
        exiting = true;
        // A background-tab close arrives with pageFlushed already true (the
        // hidden flush set it) — the early return would skip abandonment
        // forever, so flush the forms and the batch directly on that path.
        if (pageFlushed) { flushAbandonedForms(); flushBatch(true); }
        else flushPage(undefined, true);
        exiting = false;
      });
    }
    // S5: resource / HTTP error capture. Deduped, capped 20/page. SELF-LOOP
    // GUARD — the tracker's OWN ingest endpoint is excluded, or a failing
    // /api/ingest would emit a resource_error that POSTs again → infinite loop.
    const seenResErr = new Set<string>();
    let resErrCount = 0;
    const endpointHost = (() => { try { return new URL(endpoint, location.href).href.split('?')[0]; } catch { return endpoint; } })();
    function resourceError(kind: 'resource' | 'http', url: string, extra: Record<string, unknown>): void {
      try {
        if (resErrCount >= 20) return;
        const scrubbed = scrubUrl(url);
        if (scrubbed.split('?')[0] === endpointHost) return; // never report our own transport
        const fp = kind + '|' + scrubbed + '|' + (extra.status || '');
        if (seenResErr.has(fp)) return;
        seenResErr.add(fp);
        resErrCount++;
        send('resource_error', { kind, url: scrubbed, ...extra });
      } catch {
        /* swallow */
      }
    }

    function onErrorEvent(e: Event): void {
        const ev = e as ErrorEvent;
        // A resource load failure (img/script/link/media) has an element target
        // and NO message — surface it as resource_error, not a JS exception.
        // The message check is load-bearing (CVL-336 A2): Chromium delivers a
        // module script's load failure as an ErrorEvent targeted at the
        // <script> element but carrying a message ("Importing a module script
        // failed"), and routing on the target alone discarded the exception —
        // [removed when published: a note that named a real site or a private business detail]
        // WebKit targets the same failure at window, which is why only one
        // engine's phrasing ever reached the exception path.
        const t = ev.target as (Element & { src?: string; href?: string }) | null;
        if (t && t.tagName && /^(img|script|link|source|video|audio)$/i.test(t.tagName) && !ev.message) {
          resourceError('resource', t.src || t.href || '', { tag: t.tagName.toLowerCase() });
          return;
        }
        // ev.filename is empty on an element-targeted ErrorEvent — the failing
        // module's URL is on the element. Without the fallback the A2 capture
        // ships with no source, culprit NULL, and the operator cannot see
        // WHICH script failed.
        captureError('error', ev.message, ev.filename || (t && (t.src || t.href)) || undefined, ev.lineno, ev.colno, ev.error);
    }
    function onRejection(e: Event): void {
        const r = (e as PromiseRejectionEvent).reason as { message?: string; stack?: string } | undefined;
        const message = r && r.message ? r.message : String(r);
        // BUG-4: a rejected Error normally carries a stack — read the top frame
        // so rejections are attributable instead of arriving culprit-less and
        // being filed External unconditionally (the most common error class in
        // modern front-end code: every failed fetch and dynamic import).
        const top = parseFrames(r && r.stack)[0];
        captureError('unhandledrejection', message, top && top.file, top ? top.line : undefined, top ? top.col : undefined, r);
    }
    if (doErrors) {
      addEventListener('error', onErrorEvent, true); // capture phase — resource errors don't bubble
      addEventListener('unhandledrejection', onRejection);

      // Network breadcrumbs (fetch + XHR) — observe ONLY: always call the
      // original and return/throw its exact result, so the host page can never
      // be broken by the wrap. Records method+status+url (scrubbed), no bodies.
      try {
        const of = window.fetch;
        if (typeof of === 'function') {
          window.fetch = function (this: unknown, ...a: unknown[]): Promise<Response> {
            const url = String((a[0] as { url?: string })?.url ?? a[0] ?? '');
            const m = String((a[1] as { method?: string })?.method ?? 'GET').toUpperCase();
            // CVL-884 (owner Q-884tag = A): how a failed request was made: elapsed ms, its body's size and whether it was a
            // keepalive send (a sendBeacon polyfill rides fetch keepalive). Numbers and a flag, never the body. The size is
            // byteLength (a buffer or view), a Blob's size, or a string's length in UTF-16 units; null otherwise (a
            // URLSearchParams .size counts entries, FormData has none). keepalive from the init, else from a Request handed in.
            const o = a[1] as { body?: { size?: number; byteLength?: number; length?: number } | null; keepalive?: boolean } | undefined;
            const t0 = Date.now();
            return (of as (...x: unknown[]) => Promise<Response>).apply(this, a).then(
              // CVL-569: and what answered a failed one: the Response type (cors: a real cross-origin answer; default: one a
              // service worker or a page script made) and whether a service worker controls the page.
              (r) => { try { pushCrumb('fetch', `${m} ${r.status} ${scrubUrl(url)}`); if (r.status >= 400) { let sw = false; try { sw = !!navigator.serviceWorker.controller; } catch { /* no API (an insecure page) or an opaque origin (SecurityError): no service worker can control either, and the report still goes */ } resourceError('http', url, { status: r.status, rtype: r.type, sw, ms: Date.now() - t0, bytes: o?.body ? (o.body.byteLength ?? (o.body instanceof Blob ? o.body.size : o.body.length) ?? null) : null, ka: !!(o?.keepalive ?? (a[0] as { keepalive?: boolean })?.keepalive) }); } } catch { /* noop */ } return r; },
              (err) => { try { pushCrumb('fetch', `${m} ERR ${scrubUrl(url)}`); } catch { /* noop */ } throw err; },
            );
          } as typeof window.fetch;
        }
      } catch {
        /* leave fetch untouched */
      }
      try {
        const XP = XMLHttpRequest && XMLHttpRequest.prototype;
        const oOpen = XP && XP.open;
        const oSend = XP && XP.send;
        if (oOpen && oSend) {
          XP.open = function (this: XMLHttpRequest & { __cvl?: { m: string; u: string } }, ...a: unknown[]): void {
            this.__cvl = { m: String(a[0] ?? '').toUpperCase(), u: String(a[1] ?? '') };
            return (oOpen as (...x: unknown[]) => void).apply(this, a);
          } as typeof XP.open;
          XP.send = function (this: XMLHttpRequest & { __cvl?: { m: string; u: string } }, ...a: unknown[]): void {
            try {
              this.addEventListener('loadend', () => {
                try { pushCrumb('xhr', `${this.__cvl?.m || ''} ${this.status} ${scrubUrl(this.__cvl?.u || '')}`); if (this.status >= 400) resourceError('http', this.__cvl?.u || '', { status: this.status }); } catch { /* noop */ }
              });
            } catch {
              /* noop */
            }
            return (oSend as (...x: unknown[]) => void).apply(this, a);
          } as typeof XP.send;
        }
      } catch {
        /* leave XHR untouched */
      }
      // Console breadcrumbs (error/warn only) — observe, then call original.
      try {
        for (const level of ['error', 'warn'] as const) {
          const orig = console[level];
          if (typeof orig === 'function') {
            console[level] = function (this: unknown, ...a: unknown[]): void {
              // CVL-400 TRK-131: host log text can name a person or carry a secret — see scrub().
              try { pushCrumb('console.' + level, scrub(a.map((x) => String(x)).join(' ')).slice(0, 200)); } catch { /* noop */ }
              return (orig as (...x: unknown[]) => void).apply(this, a);
            } as typeof console.error;
          }
        }
      } catch {
        /* leave console untouched */
      }
    }

    // SIZE SPLIT: replay everything the boot shim buffered, in dispatch
    // order, through the same handlers live events reach — then drop the
    // handoff so a later SPA re-injection is guarded by window.convertlyft
    // alone, exactly as before the split.
    if (bootState) {
      const drain: Record<BootEventType, ((e: Event) => void) | undefined> = {
        error: doErrors ? onErrorEvent : undefined,
        unhandledrejection: doErrors ? onRejection : undefined,
        click: doAutocapture ? (onClick as (e: Event) => void) : undefined,
        touchstart: doAutocapture ? (onTouchStart as unknown as (e: Event) => void) : undefined,
        touchend: doAutocapture ? (onTouchEnd as unknown as (e: Event) => void) : undefined,
        change: doAutocapture ? onChange : undefined,
        submit: doAutocapture ? onSubmit : undefined,
        focusin: undefined, // D22: focus is not a start
        copy: doAutocapture ? onCopy : undefined,
        cut: doAutocapture ? onCopy : undefined,
        play: doAutocapture ? onMedia : undefined,
        pause: doAutocapture ? onMedia : undefined,
        ended: doAutocapture ? onMedia : undefined,
        message: doAutocapture ? onFrameMessage : undefined,
      };
      // T4 (plan Q5): a boot of another contract is never replayed through these handlers.
      if (bootMatches && Array.isArray(bootState.q)) {
        for (const item of bootState.q) {
          try {
            const [type, ev] = item;
            if ((BOOT_EVENT_TYPES as readonly string[]).indexOf(type) !== -1) drain[type as BootEventType]?.(ev);
          } catch { /* one bad replay never stops the rest */ }
        }
      }
      bootState.q = [];
      try { delete (window as unknown as { __cvlB?: BootState }).__cvlB; } catch { /* sealed */ }
    }
  }
})();
