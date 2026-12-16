/**
 * The lists the one classifier (`error-owner.ts`, spec docs/design/errors-room-2026-09-25.md §4.5)
 * reads. LISTS, NOT JUDGEMENT: each is copied with its source path and upstream commit next to it,
 * so an argument about an entry is an argument with a named upstream line, not with us.
 *
 * DATED IN THE FILENAME, the way Sentry dates its enhancement configs
 * (`grouping/enhancer/enhancement-configs/all-platforms@2026-01-20.txt`): a rule change is a new
 * file and a new `OWNER_RULES_VERSION`, so it can never silently re-classify stored history.
 *
 * Upstreams, read 2026-09-25 from shallow clones:
 *   relay              f218fa5   relay-filter/src/{browser_extensions,web_crawlers,legacy_browsers,localhost}.rs
 *   sentry-javascript  d0b4cca   packages/core/src/integrations/eventFilters.ts
 *   sentry             5fd145c   src/sentry/ingest/inbound_filters.py, api/helpers/default_inbound_filters.py
 * Relay writes each list as ONE `(?ix)` regex; it is split here into one JS RegExp per alternative
 * (case-insensitive, whitespace and `#` comments dropped as `x` mode drops them). Nothing else changed.
 *
 * pure data — no imports, no I/O.
 */

// ------------------------------------------------------------------ PORTED ---

/**
 * relay browser_extensions.rs:10-60 `EXTENSION_EXC_VALUES`, matched against the exception value.
 * Rule 2 (extensions).
 */
export const RELAY_EXTENSION_VALUES: readonly RegExp[] = [
  /top\.GLOBALS/i, // random plugins/extensions
  /originalCreateNotification/i,
  /canvas.contentDocument/i,
  /MyApp_RemoveAllHighlights/i,
  /http:\/\/tt\.epicplay\.com/i,
  /Can't\sfind\svariable:\sZiteReader/i,
  /jigsaw\sis\snot\sdefined/i,
  /ComboSearch\sis\snot\sdefined/i,
  /http:\/\/loading\.retry\.widdit\.com\//i,
  /atomicFindClose/i,
  /fb_xd_fragment/i, // Facebook borked
  /bmi_SafeAddOnload/i, // ISP "optimizing" proxy
  /EBCallBackMessageReceived/i,
  /_gCrWeb/i, // Chrome on iOS
  /conduitPage/i, // Conduit toolbar
  /null\sis\snot\san\sobject\s\(evaluating\s'elt.parentNode'\)/i, // Google Search app (iOS)
  /plugin\.setSuspendState\sis\snot\sa\sfunction/i, // Dragon Web Extension
  /Extension\scontext\sinvalidated/i, // Chrome extension message passing failure
  /webkit-masked-url:/i,
  /can't\saccess\sdead\sobject/i, // Firefox: extension touching a removed DOM node
  /Cannot\sredefine\sproperty:\s(solana|ethereum|googletag)/i, // wallet extensions; ad blockers
  /undefined\sis\snot\san\sobject\s\(evaluating\s'a\..'\)/i, // translation service in Chrome on iOS
  /Permission\sdenied\sto\saccess\sproperty\s/i, // usually an extension doing what it may not
  /Can't\sfind\svariable:\sgmo/i, // Google Search App
];

/**
 * relay browser_extensions.rs:63-80 `EXTENSION_EXC_SOURCES`, matched against the top frame's file.
 * Rule 2 (extensions).
 *
 * FOUR ENTRIES ARE NOT CARRIED OVER, deliberately: `graph\.facebook\.com`,
 * `connect\.facebook\.net`, `eatdifferent\.com\.woopra-ns\.com` and
 * `static\.woopra\.com/js/woopra\.js`. Relay drops those as vendor "flakiness"; Q2 places a
 * vendor the owner added in `apps`, so they belong to the platform registry, not to set-aside.
 */
export const RELAY_EXTENSION_SOURCES: readonly RegExp[] = [
  /^chrome(-extension)?:\/\//i, // Chrome extensions
  /^moz-extension:\/\//i, // Firefox extensions
  /^safari(-web)?-extension:\/\//i, // Safari extensions
  /webkit-masked-url/i, // Safari extensions
  /127\.0\.0\.1:4001\/isrunning/i, // Cacaoweb
  /webappstoolbarba\.texthelp\.com\//i,
  /metrics\.itunes\.apple\.com\.edgesuite\.net\//i,
  /kaspersky-labs\.com/i, // Kaspersky Protection browser extension
];

/** relay browser_extensions.rs:87 — frames that say nothing about where an error came from. */
export const RELAY_ANONYMOUS_FRAMES: readonly string[] = ['<anonymous>', '[native code]'];

/**
 * relay legacy_browsers.rs:34-43 — "filter when major version is below". These are the eight
 * current (non-deprecated) subfilters, which are exactly the set sentry turns on for every new
 * project (sentry api/helpers/default_inbound_filters.py:19-28). Rule 5 (old browsers).
 */
export const LEGACY_BROWSER_BELOW: Readonly<Record<string, number>> = {
  ie: 12,
  opera_mini: 35,
  opera: 100,
  android: 4,
  safari: 16,
  edge: 111,
  chrome: 111,
  firefox: 111,
};

/**
 * sentry-javascript eventFilters.ts:12-25 `DEFAULT_IGNORE_ERRORS`, split in two by what each entry
 * is; order within each half kept. These three are in-app browser bridges — rule 3.
 */
export const SENTRY_JS_IN_APP_BROWSER_ERRORS: readonly RegExp[] = [
  /Can't find variable: _AutofillCallbackHandler/, // Instagram webview
  /Java exception was raised during method invocation$/, // Facebook Mobile browser
  /Java object is gone$/, // Facebook Mobile browser
];

/** The rest of eventFilters.ts:12-25 `DEFAULT_IGNORE_ERRORS` — rule 4 (benign). */
export const SENTRY_JS_IGNORE_ERRORS: readonly RegExp[] = [
  /^Script error\.?$/,
  /^Javascript error: Script error\.? on line 0$/,
  /^ResizeObserver loop completed with undelivered notifications.$/,
  /^Cannot redefine property: googletag$/, // GTM with an ad blocker
  /^Can't find variable: gmo$/, // Google Search App
  /^undefined is not an object \(evaluating 'a\.[A-Z]'\)$/,
  /can't redefine non-configurable property "solana"/, // extension or Brave
  /vv\(\)\.getRestrictions is not a function/, // GTM
  /Object Not Found Matching Id:\d+, MethodName:simulateEvent/, // CEFSharp
];

/**
 * relay web_crawlers.rs:9-52 `WEB_CRAWLERS` and :55-63 `ALLOWED_WEB_CRAWLERS`, and relay
 * localhost.rs:5-6. PORTED, NOT WIRED in this version: all three match a user agent, a client IP
 * or a request Host header, and the classifier's input carries none of them (the tracker sends a
 * browser family — `chrome`, `safari`, … — never a user agent). Pinned here so the version that
 * gains those inputs ports from this commit, not from a moving upstream.
 */
export const RELAY_WEB_CRAWLERS: readonly RegExp[] = [
  /Mediapartners-Google/i,
  /AdsBot-Google/i,
  /Googlebot/i,
  /FeedFetcher-Google/i,
  /Storebot-Google/i,
  /BingBot/i,
  /BingPreview/i,
  /Baiduspider/i,
  /Slurp/i, // Yahoo
  /Sogou/i,
  /facebook/i,
  /meta-/i,
  /ia_archiver/i, // Alexa
  /bots?([\/\s);]|$)/i, // generic bot
  /spider([\/\s);]|$)/i, // generic spider
  /Slack/i,
  /Calypso\sAppCrawler/i,
  /pingdom/i,
  /lyticsbot/i,
  /AWS\sSecurity\sScanner/i,
  /HubSpot\sCrawler/i,
  /Bytespider/i,
  /Better\sUptime/i,
  /Cloudflare-Healthchecks/i,
  /GTmetrix/i,
  /BrightEdgeOnCrawl/i,
  /ELB-HealthChecker/i,
  /naver.me\/spd/i,
  /ClaudeBot/i,
  /CCBot/i,
  /OAI-SearchBot/i,
  /GPTBot/i,
  /PerplexityBot/i,
  /Applebot/i,
  /DuckDuckBot/i,
  /Lightpanda/i,
];
export const RELAY_ALLOWED_WEB_CRAWLERS: readonly RegExp[] = [/Slackbot\s1\.\d+/i, /SentryUptimeBot/i, /ChatGPT-User/i];
export const RELAY_LOCALHOST = { ips: ['127.0.0.1', '::1'], domains: ['127.0.0.1', 'localhost'], schemes: ['file'] } as const;

/**
 * sentry inbound_filters.py:371-399 (chunk-load) and :402-424 (react hydration), both on by default
 * (projectoptions/defaults.py). Globs as sentry writes them: [exception type, exception value].
 * PORTED, NOT WIRED, and on purpose:
 *   - a chunk that failed to load is placed by WHERE THE CHUNK LIVES, exactly like a failed dynamic
 *     import — the network rule refuses both (spec §4.2 rule 6, "not 'Failed to fetch dynamically
 *     imported module'");
 *   - a hydration mismatch is the site's own render bug. Sentry hides it by default; hiding a real
 *     site bug is the failure this epic corrects.
 */
export const SENTRY_CHUNK_LOAD_ERRORS: readonly (readonly [string, string])[] = [
  ['ChunkLoadError', 'Loading chunk *'], // webpack
  ['*Uncaught *', 'ChunkLoadError: Loading chunk *'],
  ['ChunkLoadError', 'Failed to load chunk *'], // turbopack
  ['*Uncaught *', 'ChunkLoadError: Failed to load chunk *'],
  ['Error', 'Uncaught (in promise): ChunkLoadError*'], // promise rejections
];
export const SENTRY_HYDRATION_ERRORS: readonly (readonly [null, string])[] = [
  [null, '*https://reactjs.org/docs/error-decoder.html?invariant={418,419,421,422,423,425}*'],
  [null, '*https://react.dev/errors/{418,419,421,422,423,425}*'],
];

// ---------------------------------------------------- PORTED FROM OUR OWN CODE ---

/**
 * packages/db/src/insight/rules-shared.ts:33-41 `BENIGN_ERROR` — rule 4 (benign). One entry moved:
 * `/^Load failed$/i` is a network abort, and spec §4.2 places it in rule 6, which reads it.
 */
export const CVL_BENIGN_ERRORS: readonly RegExp[] = [
  /_AutofillCallbackHandle/i,
  /ResizeObserver loop/i,
  /^Script error\.?$/i,
  /Non-Error promise rejection captured/i,
  /can't find variable: (webkit|__gCrWeb|ceCurrentVideo)/i,
  /Extension context invalidated/i,
];

/**
 * packages/tracker/src/tracker.ts:2643-2686 `ARTIFACT_SIGNATURES`, `webkit_message_handlers` — the
 * one tracker hint no upstream list carries. Rule 3. (The tracker's other hints are all in the
 * sentry and relay lists above; the tracker's own `browser_artifact` stamp is never decisive.)
 */
export const TRACKER_IN_APP_BROWSER_ERRORS: readonly RegExp[] = [/window\.webkit\.messageHandlers|'window\.webkit\.messa/];

/**
 * apps/web/src/dashboard/internals/analyticsInsights.js:172-175, verbatim. For a file that did not
 * load: AD_BLOCKED is set aside as `network` (rule 6), SCANNER as `browser` (rule 4) — except the
 * [removed when published: a note that named a real site or a private business detail]
 */
export const CVL_AD_BLOCKED = /doubleclick|googlesyndication|googletagmanager|googleads|adservice|google\.com\/(ccm|rmkt|pagead)/i;
export const CVL_SCANNER = /\.well-known|(^|\/)wp-|\.php(\?|\/|$)/i;
export const CVL_SCANNER_NOT = /\/wp-(content|includes)\//i;

// -------------------------------------------------------------------- OURS ---

/** Rule 1: Convertlyft's own hosts (the domain and every subdomain) and the tag's own paths. */
export const CONVERTLYFT_DOMAIN = 'convertlyft.example';
export const CONVERTLYFT_TAG_PATH = /^\/(?:(?:tracker|tracker-main|replay|heatmap)\.js$|api\/(?:ingest|public\/))/;

/**
 * Rule 3: a script an in-app browser injected into the page. `iabjs:` is the scheme of Facebook's
 * Android in-app browser — measured in the 2026-09-24 corpus (navigation_performance_logger_android).
 */
export const IN_APP_BROWSER_SCHEMES: readonly RegExp[] = [/^iabjs:\/\//i];

/**
 * Rule 6: EXACT network-abort messages (spec §4.2). Anchored, so "Failed to fetch dynamically
 * imported module: …" can never match. The one widening: newer Chrome and Safari append the host
 * [removed when published: a note that named a real site or a private business detail]
 * same abort, so a single bracketed hostname is allowed and nothing else is.
 */
export const NETWORK_ABORT_ERRORS: readonly RegExp[] = [
  /^(TypeError: )?Failed to fetch( \([^()\s]+\))?$/,
  /^(TypeError: )?Load failed( \([^()\s]+\))?$/,
  /NetworkError when attempting to fetch resource/,
  /^AbortError/,
];

/**
 * Rule 5: what old engines say when they meet syntax they predate — optional chaining `?.`,
 * nullish coalescing `??`, logical assignment, class fields `=`, private fields `#`, and regex
 * lookbehind (JavaScriptCore before Safari 16.4). Quoted is the current V8/JSC form; unquoted the
 * older one. Only ever read together with a browser below `LEGACY_BROWSER_BELOW`.
 */
export const MODERN_SYNTAX_ERRORS: readonly RegExp[] = [
  /^Unexpected token '?(\.|\?|=|#|\|\|=|&&=|\?\?=)'?$/,
  /^expected expression, got '(\.|\?|=|#)'$/,
  /^Invalid regular expression: invalid group specifier name$/,
];

/**
 * Chrome's onerror text for an uncaught exception — "Uncaught SyntaxError: …", "Uncaught (in
 * promise) TypeError: …". The tracker stores it as-is, under type `Error`, when the browser handed
 * it no error object (corpus e20, e22, e42, e44). Case-sensitive, as browsers write it. Stripped
 * once, before any rule reads the message; the type it names becomes the type.
 */
export const UNCAUGHT_PREFIX = /^Uncaught (\(in promise\) )?/;

/**
 * The module a failed dynamic import names (Chrome, Firefox). That URL is what failed, so it is
 * where the error is placed — alone: for this error class `url` is the page that asked for it.
 */
export const DYNAMIC_IMPORT_URL: readonly RegExp[] = [
  /^Failed to fetch dynamically imported module: (\S+)$/,
  /^error loading dynamically imported module: (\S+)$/,
];
