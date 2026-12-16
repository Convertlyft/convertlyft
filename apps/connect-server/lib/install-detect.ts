/**
 * WHAT THE SITE IS BUILT WITH, read off the site itself — the first half of
 * `docs/DESIGN.md` §8.
 *
 * WHY THIS EXISTS AT ALL. Matomo runs 29 detectors against the real homepage
 * and then REORDERS the install screen, and that reorder is the difference
 * between "here are nine tabs, pick one" and "we can see you're on Shopify —
 * here's your button". Our persona built their site by chatting with an AI
 * tool; they are exactly the person who cannot self-diagnose a snippet in the
 * wrong place, so guessing wrong costs us the install.
 *
 * THERE IS NO SCORE, AND THERE MUST NOT BE. `docs/DESIGN.md` §3.2 bans a
 * confidence number product-wide, and a detector is precisely where one would
 * grow back — "Shopify (92%)". So a hit carries the SIGNALS WE SAW, as strings,
 * and a room may print them. Either we found `cdn.shopify.com` in the page or
 * we did not; that is the whole claim.
 *
 * EVERY DETECTOR IS A PURE FUNCTION OF (html, headers, url). No JavaScript is
 * executed, nothing is rendered, and nothing about this module can cause an
 * event. That is not an implementation detail — it is half of Gate 5. See
 * `install-verify.ts` for the other half.
 *
 * SIGNALS WERE MEASURED, NOT GUESSED. Every pattern below was checked against
 * a real homepage on 2026-08-27 and the counts recorded in
 * `tests/install-detect.test.ts`:
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * A pattern that matched nothing real was deleted rather than kept "just in
 * case" — an unexercised detector is a claim nobody has checked.
 */

/** The nine platforms §8 names, plus the two tag managers it asks about. */
export type StackId =
  | 'shopify'
  | 'wordpress'
  | 'wix'
  | 'squarespace'
  | 'webflow'
  | 'framer'
  | 'nextjs'
  | 'react'
  | 'gtm'
  | 'ga4';

/**
 * How an install actually gets done on this platform. It decides the ORDER of
 * the three paths, so it is a property of the platform rather than of the
 * screen.
 *
 *   hosted    a themed site with no repository we can open a pull request on
 *   code      a codebase; a one-line draft pull request is the best path
 *   manager   a tag manager is already on the page, so there is a container to
 *             paste into that needs no template edit at all
 */
export type StackKind = 'hosted' | 'code' | 'manager';

export interface StackHit {
  readonly id: StackId;
  readonly name: string;
  readonly kind: StackKind;
  /** What we saw, verbatim. Never a score — see the header. */
  readonly signals: readonly string[];
  /**
   * Where the tag goes on this platform, in the owner's own words. Empty for a
   * detector that says nothing about placement (GA4).
   */
  readonly placement: string;
}

/**
 * HOW the tag was found, because the two are not equally good news.
 *
 *   element    a real `<script src=".../tracker.js" …>` in the served HTML
 *   referenced the tracker's address appears, but not as a script element —
 *              a `<link rel="preload">`, or a framework payload that will
 *              create the element after hydration
 *
 * [removed when published: a note that named a real site or a private business detail]
 * Next.js app whose tag is rendered through `<Script>`, so the served HTML
 * carries only `<link rel="preload" href=".../tracker.js">` and an escaped
 * `\"data-workspace-key\":\"pk_…\"` inside the React payload. The tag works
 * perfectly. A detector that looked only for a script element would have told
 * that owner their tag was missing — a confident, wrong answer about the one
 * thing this whole flow exists to establish.
 */
export type TagPresence = 'element' | 'referenced';

export type TagFinding =
  | { readonly state: 'absent' }
  /** A Convertlyft tag is on the page. `key` is what it carries. */
  | {
      readonly state: 'present';
      readonly how: TagPresence;
      readonly key: string | null;
      readonly matchesWorkspace: boolean;
    };

export interface StackReport {
  /** What we asked for. */
  readonly url: string;
  /** Where we ended up, after redirects. */
  readonly finalUrl: string;
  readonly status: number;
  readonly stacks: readonly StackHit[];
  readonly tag: TagFinding;
}

/**
 * The user agent every outbound request in the install flow carries — the
 * homepage read here AND the collector probe in `install-verify.ts`.
 *
 * IT CONTAINS THE LITERAL SUBSTRING `Bot` ON PURPOSE, and that is the whole
 * exclusion mechanism (§8 item 2). `packages/db/src/ua-denylist.ts` is the ONE
 * denylist shared by the tracker and by `/api/ingest`, and ingest answers 202
 * and STORES NOTHING for any request whose agent matches it. So a hit this
 * flow makes cannot reach a customer's numbers, enforced by the collector
 * rather than by our good intentions — and `tests/install-detect.test.ts`
 * fails if this string ever stops matching that list.
 *
 * It is deliberately NOT a browser string. Claiming to be Chrome to get past a
 * filter would also make our verification traffic indistinguishable from a real
 * visitor, which is the exact failure this constant exists to prevent.
 */
export const INSTALL_VERIFY_USER_AGENT =
  'Convertlyft-InstallVerifyBot/1 (+https://convertlyft.example/install)';

/** A real script element loading the tracker. Self-hosted copies still count.
 *  S11: the address may carry a query — new snippets load `/tracker.js?k=<key>`
 *  — and without the optional group that line read as merely `referenced`. */
export const TAG_ELEMENT_RE = /<script[^>]*\bsrc=["'][^"']*\/tracker\.js(?:\?[^"']*)?["'][^>]*>/gi;
/** The tracker's address ANYWHERE — preload link, or an escaped framework
 *  payload (`\"src\":\"https:\/\/…\/tracker.js\"`). */
export const TAG_REFERENCE_RE = /tracker\.js/i;
/**
 * The key, in either spelling the real world produces:
 *   data-workspace-key="pk_…"            a plain attribute
 *   \"data-workspace-key\":\"pk_…\"      the same thing inside an RSC payload
 * The backslashes are optional at every position, which is what makes one
 * pattern cover both.
 */
const TAG_KEY_RE = /data-workspace-key\\?["']?\s*[:=]\s*\\?["']([A-Za-z0-9_-]+)\\?["']/gi;

interface Detector {
  readonly id: StackId;
  readonly name: string;
  readonly kind: StackKind;
  readonly placement: string;
  /** Each entry: the human name of the signal, and how to find it. */
  readonly signals: readonly (readonly [label: string, probe: RegExp])[];
  /** Header signals, checked case-insensitively by name. */
  readonly headers?: readonly (readonly [label: string, name: string, probe: RegExp])[];
}

/**
 * ORDER IS MEANINGFUL: the first hosted or code platform found is the one the
 * screen reorders around. Shopify before WordPress because a Shopify theme can
 * carry a WordPress-looking path and not the other way round; Next.js before
 * React because Next IS React and naming the outer one is more useful.
 */
const DETECTORS: readonly Detector[] = [
  {
    id: 'shopify',
    name: 'Shopify',
    kind: 'hosted',
    placement:
      'Online Store → Themes → … → Edit code → layout/theme.liquid, on the line before </head>.',
    signals: [
      ['the Shopify CDN', /cdn\.shopify\.com/i],
      ['Shopify.theme', /Shopify\.theme/],
      ['a myshopify.com address', /myshopify\.com/i],
      ['the Shopify checkout script', /shopify_pay|shopify-features/i],
    ],
    headers: [['a Shopify shop id', 'x-shopid', /.+/], ['Shopify serving the page', 'powered-by', /shopify/i]],
  },
  {
    id: 'wordpress',
    name: 'WordPress',
    kind: 'hosted',
    placement:
      'Appearance → Theme File Editor → header.php, before </head> — or any "insert headers and footers" plugin.',
    signals: [
      ['the wp-content folder', /\/wp-content\//i],
      ['the wp-includes folder', /\/wp-includes\//i],
      ['WordPress named as the generator', /<meta[^>]+name=["']generator["'][^>]*content=["']WordPress/i],
      ['the WordPress JSON API link', /rel=["']https:\/\/api\.w\.org\//i],
    ],
  },
  {
    id: 'wix',
    name: 'Wix',
    kind: 'hosted',
    placement: 'Settings → Custom Code → Add Custom Code, loaded on all pages, in the Head.',
    signals: [
      ['the Wix asset host', /static\.parastorage\.com/i],
      ['Wix named as the generator', /<meta[^>]+content=["']Wix\.com Website Builder/i],
      ['the Wix client bundle', /wixstatic\.com|wix-code|wixapps/i],
    ],
    headers: [['a Wix request id', 'x-wix-request-id', /.+/]],
  },
  {
    id: 'squarespace',
    name: 'Squarespace',
    kind: 'hosted',
    // Menu path re-read 2026-11-12 (support.squarespace.com 217644727, 205815908): 7.1 keeps it under Pages, 7.0 under Website Tools.
    placement: 'Pages → Custom Code → Code Injection (on version 7.0: Website Tools → Code Injection), in the Header box.',
    signals: [
      ['the Squarespace asset host', /static1\.squarespace\.com/i],
      ['Squarespace named as the generator', /<meta[^>]+content=["']Squarespace["']/i],
      ['the Squarespace runtime', /Squarespace\.afterBodyLoad|squarespace-headers/i],
    ],
  },
  {
    id: 'webflow',
    name: 'Webflow',
    kind: 'hosted',
    // Menu path re-read 2026-11-12 (help.webflow.com 33961357265299).
    placement: 'Site settings → Custom code → Head code. Save changes, then publish.',
    signals: [
      ['a Webflow site id on <html>', /\bdata-wf-site=/i],
      ['Webflow named as the generator', /<meta[^>]+content=["']Webflow["']/i],
      ['the Webflow asset host', /assets\.website-files\.com|assets-global\.website-files\.com/i],
    ],
  },
  {
    id: 'framer',
    name: 'Framer',
    kind: 'hosted',
    // [removed when published: a note that named a real site or a private business detail]
    placement: 'Project Settings → Custom Code → Add Script. Place it in the head and leave it on all pages.',
    signals: [
      ['the Framer asset host', /framerusercontent\.com/i],
      ['Framer named as the generator', /<meta[^>]+content=["']Framer/i],
      ['the Framer runtime', /__framer|framer-appear-id/i],
    ],
  },
  {
    id: 'nextjs',
    name: 'Next.js',
    kind: 'code',
    placement: 'app/layout.tsx (or pages/_document.tsx) — one line inside <head>.',
    signals: [
      ['the Next.js asset folder', /\/_next\/static/i],
      ['the Next.js data island', /__NEXT_DATA__/],
    ],
    headers: [['Next.js serving the page', 'x-powered-by', /next\.js/i]],
  },
  {
    id: 'react',
    name: 'React',
    kind: 'code',
    placement: 'The shared shell — index.html, or whichever component renders <head>.',
    signals: [
      ['a React root attribute', /\bdata-reactroot\b/i],
      ['the React devtools hook', /__REACT_DEVTOOLS_GLOBAL_HOOK__/],
      ['a React bundle', /\breact-dom(\.production)?(\.min)?\.js/i],
    ],
  },
  {
    id: 'gtm',
    name: 'Google Tag Manager',
    kind: 'manager',
    placement:
      'Tags → New → Tag Configuration → Custom HTML. Choose the trigger All Pages and save.',
    signals: [
      ['the GTM loader', /googletagmanager\.com\/gtm\.js/i],
      ['a GTM container id', /\bGTM-[A-Z0-9]{4,}\b/],
    ],
  },
  {
    id: 'ga4',
    name: 'Google Analytics 4',
    kind: 'manager',
    // GA4 says nothing about where OUR tag goes; it says the site is already
    // measured, which changes what the room should say, not what it should do.
    placement: '',
    signals: [
      ['the GA4 loader', /googletagmanager\.com\/gtag\/js\?id=G-/i],
      ['a GA4 measurement id', /\bG-[A-Z0-9]{8,12}\b/],
    ],
  },
];

/**
 * PageFlows A2: every platform that has a place to paste, in the order above,
 * so the setup screen can say where the line goes on a platform the owner picks
 * when we detected a different one, or none. Same words as the detected path.
 */
export const PLATFORM_PLACEMENTS: readonly { id: string; name: string; placement: string }[] = DETECTORS
  .filter((d) => d.placement)
  .map(({ id, name, placement }) => ({ id, name, placement }));

function headerValue(headers: Readonly<Record<string, string>>, name: string): string | null {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return null;
}

export interface DetectInput {
  readonly url: string;
  readonly finalUrl: string;
  readonly status: number;
  readonly html: string;
  readonly headers: Readonly<Record<string, string>>;
  /** This workspace's public key, so "present" can become "present and ours". */
  readonly publicKey: string;
}

/**
 * The Convertlyft tag on the page, and whether the key it carries is this
 * workspace's.
 *
 * A KEY THAT IS NOT OURS IS THE MOST USEFUL FINDING THIS FUNCTION MAKES. It is
 * what happens when somebody pastes a snippet copied from a different site, or
 * from a tutorial, and it presents to the owner as "installed and reporting
 * nothing" — the single hardest install failure to self-diagnose, and the one
 * an AI-built site is most likely to have.
 */
export function findTag(html: string, publicKey: string): TagFinding {
  const elements = html.match(TAG_ELEMENT_RE);
  const how: TagPresence | null =
    elements !== null && elements.length > 0
      ? 'element'
      : TAG_REFERENCE_RE.test(html)
        ? 'referenced'
        : null;
  if (how === null) return { state: 'absent' };

  // Every key on the page, in order. A page may legitimately carry more than
  // one tag, and reporting whichever came first would make ordering decide the
  // answer — so OURS wins if it is there at all.
  const keys: string[] = [];
  TAG_KEY_RE.lastIndex = 0;
  for (let m = TAG_KEY_RE.exec(html); m !== null; m = TAG_KEY_RE.exec(html)) {
    if (m[1] !== undefined) keys.push(m[1]);
  }
  if (keys.includes(publicKey)) {
    return { state: 'present', how, key: publicKey, matchesWorkspace: true };
  }
  return { state: 'present', how, key: keys[0] ?? null, matchesWorkspace: false };
}

export function detectStack(input: DetectInput): StackReport {
  const hits: StackHit[] = [];
  for (const detector of DETECTORS) {
    const signals: string[] = [];
    for (const [label, probe] of detector.signals) {
      if (probe.test(input.html)) signals.push(label);
    }
    for (const [label, name, probe] of detector.headers ?? []) {
      const value = headerValue(input.headers, name);
      if (value !== null && probe.test(value)) signals.push(label);
    }
    if (signals.length > 0) {
      hits.push({
        id: detector.id,
        name: detector.name,
        kind: detector.kind,
        signals,
        placement: detector.placement,
      });
    }
  }
  return {
    url: input.url,
    finalUrl: input.finalUrl,
    status: input.status,
    // Next.js IS React, so reporting both names one thing twice. Next stays.
    stacks: hits.filter((hit) => !(hit.id === 'react' && hits.some((h) => h.id === 'nextjs'))),
    tag: findTag(input.html, input.publicKey),
  };
}

/**
 * WHICH OF THE THREE PATHS GOES FIRST, and the sentence that says why.
 *
 * §8 fixes the base order — paste · draft pull request · a paragraph for the
 * site builder — and says detection REORDERS it. This is that reorder, and it
 * is the whole point of the detector: an owner on Shopify does not need to be
 * asked which of nine things they are on.
 *
 * `repoConnected` is a fact about the workspace, not about the page, so it is
 * passed in. Offering "we'll open a pull request" to somebody with no repository
 * connected is offering a button that cannot work.
 */
export type InstallPathId = 'paste' | 'pull-request' | 'ai-builder';

export interface PathOrder {
  readonly order: readonly InstallPathId[];
  /** Why this order, in the owner's words. One sentence, always true. */
  readonly because: string;
  /** The platform the order was chosen for, when one was recognised. */
  readonly platform: string | null;
}

export function orderPaths(report: StackReport, repoConnected: boolean): PathOrder {
  const primary = report.stacks.find((hit) => hit.kind === 'hosted' || hit.kind === 'code') ?? null;
  const manager = report.stacks.find((hit) => hit.id === 'gtm') ?? null;

  if (primary !== null && primary.kind === 'hosted') {
    return {
      order: ['paste', 'ai-builder', 'pull-request'],
      because: `We can see you are on ${primary.name}, so pasting the line is the whole job — ${primary.placement}`,
      platform: primary.name,
    };
  }
  if (primary !== null && primary.kind === 'code' && repoConnected) {
    return {
      order: ['pull-request', 'ai-builder', 'paste'],
      because: `We can see ${primary.name} and your repository is connected, so we can open the one-line change for you to look at.`,
      platform: primary.name,
    };
  }
  if (primary !== null && primary.kind === 'code') {
    return {
      // The persona's path. They still have the tool that built the site open
      // in another tab, and no repository connected to us.
      order: ['ai-builder', 'paste', 'pull-request'],
      because: `We can see ${primary.name}. If a tool built this site for you, hand it the paragraph below — that is the shortest way in.`,
      platform: primary.name,
    };
  }
  if (manager !== null) {
    return {
      order: ['paste', 'ai-builder', 'pull-request'],
      because:
        'We could not tell what the site is built with, but Google Tag Manager is already on it — so there is a container to paste into and no template to edit.',
      platform: manager.name,
    };
  }
  return {
    order: ['paste', 'ai-builder', 'pull-request'],
    because:
      'We could not tell what this site is built with, so these are in the order that works most often. Nothing here depends on us being right.',
    platform: null,
  };
}
