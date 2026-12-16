/**
 * THE SHARED TRUTH LAYER for the three brand-direction candidates.
 *
 * Why this file exists: the owner is picking a visual direction, so the three
 * candidate pages must differ ONLY in design. If each page carried its own
 * copy, the comparison would measure whichever page got written best, not
 * which direction is right. Every sentence, every figure and every receipt
 * below is imported unchanged by /preview/a, /preview/b and /preview/c.
 *
 * ────────────────────────────────────────────────────────────────────────
 * PROVENANCE. Every figure here is traced to a producing file. CLAUDE.md:
 * "Never invent a number… no connector → 'we cannot measure this yet'".
 * BRAND.md: "Never invent numbers. Dogfood stats on the landing must be real."
 *
 * Figures BANNED from these pages, and why (audit 2026-08-14):
 * [removed when published: a note that named a real site or a private business detail]
 *    The old value still sits in design-exports/convertlyft-pitch-deck.html
 * [removed when published: a note that named a real site or a private business detail]
 *  · "100%" delivery — FALSE. packages/tracker/src/tracker.ts:517 caps at 5
 *    attempts; :548-561 drops non-429/5xx 4xx terminally; the offline queue
 *    caps at 100, oldest first. Events CAN be lost.
 * [removed when published: a note that named a real site or a private business detail]
 *    and :910-912: "Status: PREPARATION ONLY. Nothing here has been
 * [removed when published: a note that named a real site or a private business detail]
 *    count may appear on these pages in any form.
 * [removed when published: a note that named a real site or a private business detail]
 *    third-party property, and repo-read rather than observed. DOGFOOD.md:913.
 *
 * The only live numbers these pages may render come from our own public
 * funnel share token at request time, through the same DOGFOOD gate the
 * shipped landing uses — so a dogfood claim and its numbers stand or fall
 * together. Nothing here is pre-written.
 * ──────────────────────────────────────────────────────────────────────── */

/** Evidence class per CLAUDE.md:23. Rendered next to any figure that has one. */
export type EvidenceClass = 'measured' | 'indexed' | 'modelled';

export const PROMISE = 'Your conversion team, on autopilot.';

/**
 * The one-line thesis the whole page argues. Drawn from the capability
 * ledger's own conclusion: ten incumbents show you data; the gap is the
 * sentence that says what to do, and the proof that it isn't invented.
 */
export const THESIS =
  'Every analytics tool on the market shows you data. Convertlyft reads it and tells you what to fix — and every number it shows you can be traced to the code that produced it.';

/**
 * Split into two clauses because every candidate emphasises the second half
 * and only the second half. Splitting a joined string at a magic substring in
 * the page component was the alternative, and it breaks silently the first
 * time somebody edits the wording.
 */
export const SUBHEAD_LEAD =
  'One read-only script tag watches your funnel, behaviour, errors, speed and where your sales come from.';
export const SUBHEAD_EMPH =
  'Every morning at 06:00 UTC you get a short briefing in plain English: what changed, on which page, and what to check.';

/** The joined form, for <meta> descriptions. */
export const SUBHEAD = `${SUBHEAD_LEAD} ${SUBHEAD_EMPH}`;

/* ───────────────────────── what actually ships ───────────────────────── */

/**
 * The ten surfaces a customer can open today, verbatim from the shipped nav
 * (apps/web/app/app/components/app-shell.tsx). Grouped exactly as the product
 * groups them. The site has never shown these; the app has always had them.
 *
 * `note` is the honest caveat from the capability ledger. A surface with a
 * caveat renders it — the point of this page set is that we say the hard part
 * out loud, because the ledger proves the product already does internally.
 */
export const SURFACES: ReadonlyArray<{
  group: 'Watch' | 'Act' | 'Then';
  name: string;
  route: string;
  blurb: string;
  note?: string;
}> = [
  {
    group: 'Watch',
    name: 'Overview',
    route: '/app',
    blurb:
      'Your six-stage funnel — Awareness, Interest, Consideration, Intent, Purchase, Loyalty — the live event stream, today’s briefing and the changes you marked.',
  },
  {
    group: 'Watch',
    name: 'Funnel & behavior',
    route: '/app/cro',
    blurb:
      'Rage clicks, dead clicks, form abandonment and page engagement, with a click heatmap over the page itself.',
    note:
      'Heatmap dots are window-relative — a click made after scrolling sits at its window position. The panel says so on screen.',
  },
  {
    group: 'Watch',
    name: 'Session replays',
    route: '/app/replays',
    blurb:
      'Watch a real visit back step by step: what they saw, what they clicked, where they gave up.',
    note:
      'A structural replay, not a video. No stylesheets and no images are ever recorded, so it draws an outline of your page.',
  },
  {
    group: 'Watch',
    name: 'Paid media',
    route: '/app/paid',
    blurb: 'Which channels and campaigns bring visits, and which bring money.',
    note:
      'Built from UTM tags and referrers, not ad-account data. Sessions that never carried a channel land in a real "unknown" bucket rather than being dropped or guessed.',
  },
  {
    group: 'Watch',
    name: 'Errors',
    route: '/app/errors',
    blurb:
      'Grouped JavaScript exceptions with cause chains, breadcrumbs and de-minified stack frames.',
    note:
      'Crash-free can report "unmeasurable" — it names what it could not see instead of printing a false 100%.',
  },
  {
    group: 'Watch',
    name: 'Performance',
    route: '/app/perf',
    blurb:
      'Core Web Vitals per page — LCP, CLS and INP at the 75th percentile, from your real visitors.',
    note:
      'Each metric is percentiled over its own samples, never the union — a page with LCP but no INP shows an honest blank.',
  },
  {
    group: 'Act',
    name: 'Issues',
    route: '/app/issues',
    blurb:
      'A queue of what to fix, from the detectors, from your errors, or from you. Close one and it tells you whether the numbers actually moved.',
    note:
      'The verdict can be "not enough data yet", "too soon" or "no baseline" — it will not manufacture a result to close a row.',
  },
  {
    group: 'Act',
    name: 'Approvals',
    route: '/app/approvals',
    blurb:
      'Nothing changes anything until you approve it. Every proposal is reversible, and applying one is a decision you make.',
    note:
      'The only wired vendor write path today is Google Ads. Nothing here can write to your website.',
  },
  {
    group: 'Then',
    name: 'Channels',
    route: '/app/channels',
    blurb:
      'Connect Search Console, GA4, Google Ads and Business Profile with read-only scopes.',
    note:
      'We hold none of your refresh tokens. Our database stores an account reference and a status — it can tell you a channel is connected, it cannot authenticate as you.',
  },
  {
    group: 'Then',
    name: 'Settings',
    route: '/app/settings',
    blurb:
      'Your keys, your funnel rules, your read-only teammate seats, your digest email preferences and your public share link.',
    note:
      'A teammate seat is read-only, and we send no email — you get an invite link to pass on yourself.',
  },
];

/* ─────────────────────── the digest, honestly ─────────────────────── */

/**
 * The six detector kinds the 06:00 UTC cron actually computes, verbatim from
 * lib/digest-copy.ts. The shipped landing showed four sample sentences; this
 * shows the real, complete vocabulary — a stronger claim, and a true one.
 *
 * NUMBERLESS BY LAW. apps/web/app/page.tsx:19-20 — "The digest card is a
 * labelled SAMPLE with no numbers in it." That prohibition carries here.
 */
export const DETECTORS: ReadonlyArray<{
  kind: string;
  tone: 'lift' | 'leak' | 'broken' | 'quiet';
  label: string;
  sample: string;
  path: string;
}> = [
  {
    kind: 'leak',
    tone: 'leak',
    label: 'Leak',
    sample:
      'Checkout is converting well below its usual rate — fewer of the people who reached it yesterday went on to buy.',
    path: '/checkout',
  },
  {
    kind: 'lift',
    tone: 'lift',
    label: 'Lift',
    sample: 'Your homepage → product step is converting better than its last seven days.',
    path: '/',
  },
  {
    kind: 'new_issue',
    tone: 'broken',
    label: 'New issue',
    sample:
      'A new error appeared yesterday — TypeError: cannot read properties of null — on this page.',
    path: '/collections/summer',
  },
  {
    kind: 'vitals_regression',
    tone: 'broken',
    label: 'Vitals regression',
    sample:
      'This page got slower for real visitors — its largest element now paints outside the good threshold.',
    path: '/products/kettle',
  },
  {
    kind: 'dead_page',
    tone: 'quiet',
    label: 'Dead page',
    sample:
      'This page gets steady traffic, but nobody clicks, scrolls or fills anything on it. It could be sending people to bestsellers.',
    path: '/pages/our-story',
  },
  {
    kind: 'channel_reauth',
    tone: 'leak',
    label: 'Channel reauth',
    sample:
      'Search Console stopped answering for this property — reconnect it, or tomorrow’s briefing cannot measure search.',
    path: '/app/channels',
  },
];

/** A digest with nothing in it is a real result, not a failure. */
export const QUIET_DIGEST =
  'Some mornings the briefing says nothing is wrong. That is a finding too — a quiet digest is a real digest, and only "pending" means we had no data.';

/* ─────────────────────────── the receipts ─────────────────────────── */

/**
 * THE DIFFERENTIATOR. Not a feature list — the enforcement points. Each row
 * is a guarantee that a test or a code path makes true, named with the file
 * that makes it true, so a reader can check us instead of trusting us.
 *
 * Trust is the #1 hurdle (BRAND.md) and no incumbent publishes this.
 * Every row was verified against HEAD in the capability audit; do not add a
 * row without a file path behind it.
 */
export const RECEIPTS: ReadonlyArray<{ claim: string; enforcedIn: string }> = [
  {
    claim: 'Your visitors’ form entries never leave their browser. We record that a field was touched, never what was typed into it.',
    enforcedIn: 'packages/tracker/src/tracker.ts · docs/TRACKING.md:86-88',
  },
  {
    claim:
      'Session replay masks by default: every piece of text becomes its length. Input values never leave the page even with masking turned off — and a password’s length is withheld too.',
    enforcedIn: 'packages/tracker/src/replay.ts:56-59, 140-144, 348-351',
  },
  {
    claim:
      'There is no server-side redaction step for us to skip. The recorder masks before sending, so masking cannot drift out of step with what we store.',
    enforcedIn: 'apps/web/app/api/replay/ingest/route.ts:62-65',
  },
  {
    claim:
      'Phone numbers and email addresses in links are reduced to the bare scheme before anything is sent — matched by parsed protocol, so spacing and capitalisation cannot sneak one through.',
    enforcedIn: 'docs/TRACKING.md:56, 82',
  },
  {
    claim:
      'Revenue is never estimated. A figure appears only with a purchase, a positive finite amount and a valid ISO-4217 currency. An unparseable amount produces nothing — never a zero.',
    enforcedIn: 'apps/web/lib/revenue.ts:22-39',
  },
  {
    claim:
      'Absent is absent, never zero. Where we measured nothing you get a blank and the reason, not a confident number.',
    enforcedIn: 'apps/web/app/api/reports/kpi · apps/web/app/api/reports/errors',
  },
  {
    claim:
      'A sentence the detectors cannot justify fails our build. A test walks every file in the repository looking for claims the engine cannot support.',
    enforcedIn: 'apps/web/tests/43-naming-claims-gate.test.ts',
  },
  {
    claim:
      'The session story never tells you why. A causal phrase throws on our server before the response is even assembled — correlation is not sold to you as cause.',
    enforcedIn: 'apps/web/lib/session-narrative.ts',
  },
  {
    claim:
      'The tag can only write. The key on your website can never read anything back — not your funnel, not your errors, nothing.',
    enforcedIn: 'docs/AGENT-MAP.md §2 · authenticateWorkspaceKey',
  },
  {
    claim:
      'Your secret key is unrecoverable by us. We store a SHA-256 hash; reading that column gets an attacker nothing usable, and rotating retires the old key immediately.',
    enforcedIn: 'migration 0032 · apps/web/app/api/workspaces/[id]/secret-key/route.ts',
  },
  {
    claim:
      'We hold none of your Google credentials. Refresh tokens live with our connection broker; our database stores an account reference and a status and cannot authenticate as you.',
    enforcedIn: 'docs/CONNECT-PROMOTION.md · migration 0033 (no token columns)',
  },
  {
    claim: 'Connector scopes are read-only. We ask Google for permission to read, never to publish.',
    enforcedIn: 'docs/CONNECTORS.md',
  },
  {
    claim:
      'A stale connection says “we cannot measure this yet”, never “no change”. A missing measurement is not a measured null result.',
    enforcedIn: 'apps/web/lib/seo-connector-health.ts',
  },
  {
    claim:
      'Bots are filtered and never given an identity. A headless browser emits one “filtered” event and stops; it can never enter your funnel.',
    enforcedIn: 'docs/TRACKING.md:57, 95',
  },
  {
    claim:
      'Consent signals ride along, they are not quietly used against you. Do-Not-Track and Global Privacy Control are stamped on every event; what to do about them stays your decision.',
    enforcedIn: 'docs/TRACKING.md:127-130',
  },
  {
    claim:
      'Your data is append-only. We never update or delete an event — a correction arrives as a new one, so history cannot be rewritten.',
    enforcedIn: 'docs/AGENT-MAP.md §1 rule 3 · apps/web/lib/validate-ingest.ts',
  },
  {
    claim:
      'A shared funnel link leaks nothing personal — stage names, visitor counts and conversion only. No identities, no properties, no revenue.',
    enforcedIn: 'apps/web/lib/public-funnel.ts · apps/web/app/api/public/funnel/[token]/route.ts',
  },
  {
    claim:
      'Our own production refuses to start on development-mode authentication or signing. It fails at deploy time naming the missing variable, rather than as somebody’s locked-out account.',
    enforcedIn: 'apps/web/lib/production-guard.ts',
  },
  {
    claim:
      'A change we propose has to be exactly the fix its rule makes — not merely a file we are allowed to touch. Anything else in the diff is refused, the rule list is hard-coded rather than configurable by anything a scanner produces, and every pull request opens as a draft for a person to merge.',
    enforcedIn: 'apps/web/lib/diff-guard.ts · apps/web/lib/repo-pr.ts',
  },
  {
    claim:
      'Pointer capture and replay are each double opt-in — on the tag and again in your workspace — and either can be killed from our side without you touching your site.',
    enforcedIn: 'apps/web/app/api/heatmap/ingest/route.ts · apps/web/app/api/replay/ingest/route.ts:50-53',
  },
];

/* ──────────────────────── weight, measured ──────────────────────── */

/**
 * The tracker's own size. docs/TRACKING.md:14 is the authoritative
 * measurement and the ceiling is re-proven on every run by
 * packages/tracker/tests/tracker.test.ts:1906-1912 (byteLength < 12*1024).
 *
 * The comparators are `indexed`, from the 2026-08-09 adversarial gauntlet
 * (docs/TRACKING.md:203-206), with no raw artifact stored — so they keep the
 * tilde and are NEVER expressed as a ratio. "a fifth of GA4" is arithmetically
 * wrong (11.2/50 = 22%) as well as unsourced.
 */
export const WEIGHT = {
  ours: { bytes: 11431, label: '11.2 KB', evidence: 'measured' as EvidenceClass },
  ceiling: { label: '15 KB', note: 'a hard ceiling our test suite refuses to let us cross' },
  others: [
    { name: 'Google Analytics 4', label: '~50 KB', evidence: 'indexed' as EvidenceClass },
    { name: 'Sentry browser SDK', label: '~30 KB', evidence: 'indexed' as EvidenceClass },
  ],
  source: 'docs/TRACKING.md:14 — re-proven every run by tracker.test.ts:1906',
};

/* ───────────────────────── the install ───────────────────────── */

/**
 * The real install, including the parts that are work. DOGFOOD.md H1-H9 is an
 * internal document written to test "live in an afternoon" against three sites
 * we own, and its verdict was the opposite — so the honest version of this
 * section names the two things that genuinely need a human, rather than
 * repeating a claim our own evidence log contradicts.
 */
export const INSTALL: ReadonlyArray<{ n: number; title: string; body: string; caveat?: string }> = [
  {
    n: 1,
    title: 'Paste one tag in your <head>',
    body:
      'On every page. If an AI built your site, paste our instruction block into its chat instead — it tells the builder the tag is read-only and must not change your pages.',
    caveat:
      'If your site sends a Content-Security-Policy, it has to allow convertlyft.example or the tag never runs.',
  },
  {
    n: 2,
    title: 'Say whether you sell or you take enquiries',
    body:
      'That one choice writes your funnel rules — products and collections for a shop, services and contact for a lead-gen site — so all six stages mean something before you have configured anything.',
    caveat:
      'Check the paths it guessed. If your prices live at /our-fees rather than /pricing, one rule needs your hand — otherwise that stage reads near-zero and looks like a real drop.',
  },
  {
    n: 3,
    title: 'Watch the first visit land',
    body:
      'The live check confirms your install the moment a visit arrives — including your own. Then the funnel, the behaviour, the errors, the speed and the channels all open up.',
    caveat:
      'Your own visits count as internal, so they confirm the install without appearing in reports. A confirmed install and an empty dashboard is the normal first hour.',
  },
  {
    n: 4,
    title: 'Read your first briefing',
    body:
      'The next morning at 06:00 UTC, the first digest lands — in the product and in your inbox.',
  },
];

/** Verbatim from apps/web/lib/snippet.ts:14 — never retyped by hand. */
export const SNIPPET_NOTE =
  'The tag is read-only. Nothing Convertlyft runs can change your website.';

/* ─────────────────────── the incumbent gap ─────────────────────── */

/**
 * The comparison, reframed. The shipped landing argued it as a 4-row grey
 * table; the argument itself is sound and survives.
 *
 * The pitch deck's competitor traffic bars are deliberately NOT here: they are
 * modelled search-footprint estimates (DataForSEO Labs), they argue market
 * size to an investor rather than value to a customer, and a modelled figure
 * on a marketing page has to carry its model owner and the word "estimated"
 * to be honest — which is a lot of apparatus for an argument this page makes
 * better in words.
 */
export const LEDGER: ReadonlyArray<{ stage: string; usual: string; ours: string; upcoming?: boolean }> = [
  {
    stage: 'Seeing a problem',
    usual: 'Four tabs: analytics, heatmaps, an error tracker, the ad manager',
    ours: 'One page — funnel, behaviour, replays, errors, speed and channels together',
  },
  {
    stage: 'Understanding it',
    usual: 'You read the charts yourself, or you pay somebody who can',
    ours: 'A briefing in plain English: what changed, on which page, and what to check',
  },
  {
    stage: 'Trusting it',
    usual: 'A confident number with nothing behind it',
    ours: 'Every guarantee names the file that enforces it, and absent stays absent instead of becoming zero',
  },
  {
    stage: 'Fixing it',
    usual: 'Write a ticket, wait, hope',
    ours: 'The briefing names the page and the step. Agents that draft the change for your approval are next.',
    upcoming: true,
  },
  {
    stage: 'Proving the fix',
    usual: 'Nobody measures; wins go unnoticed',
    ours: 'The tracker that found it measures what your change did — and says "not enough data yet" when that is the truth',
  },
];

/* ───────────────────────── the roadmap ───────────────────────── */

/**
 * Present tense and future tense, kept apart. Everything in `next` has code
 * on the server and NO customer-facing surface, which is exactly why it is
 * labelled rather than shown: there is no screen to photograph.
 */
export const ROADMAP = {
  today:
    'Ten surfaces you can open, the daily briefing, read-only teammate seats, and a share link for your funnel.',
  next: [
    'A CRO recommender that proposes the change, not just the problem',
    'An SEO operator and an ads copilot, reporting the same way the briefing does',
    'Fixes delivered as a draft pull request you approve',
    'Single sign-on and billing',
  ],
  nextNote:
    'None of these is running for a customer today. When one arrives it will arrive the same way everything else did — with the measurement attached.',
};

/* ─────────────────────────── questions ─────────────────────────── */

export const FAQ: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: 'What exactly do I install?',
    a: 'One <script> tag in your <head>, 11.2 KB gzipped, loaded with defer so it never blocks your page. It is read-only: it reads what happens on your pages and sends it to us. Nothing it does can change your site.',
  },
  {
    q: 'Is this another dashboard I have to learn to read?',
    a: 'No — that is the whole point. The dashboards are there when you want them, but the product’s job is the morning briefing: a handful of plain-English sentences naming the page and the step that needs you. If we ever show you a chart without telling you what it means, we have failed.',
  },
  {
    q: 'How do I know you are not making the numbers up?',
    a: 'Because we published the enforcement points. Every guarantee on this page names the file that makes it true, and a test in our repository fails the build if a sentence claims something our detectors cannot support. Where we measured nothing you get a blank and a reason, never a confident zero.',
  },
  {
    q: 'I run a service business, not a shop. Does the funnel still work?',
    a: 'Yes. You pick lead-gen at setup and the same six stages map to enquiries instead of orders — services and contact pages instead of products and collections, and the deal you close off-site posted from your own back office.',
  },
  {
    q: 'Can you see what my visitors type?',
    a: 'No. We record that a field was touched and which kind it was, never its contents, and in session replay every piece of text is replaced by its length before it leaves the browser. Input values never leave the page at all — and we withhold a password’s length as well.',
  },
  {
    q: 'Will it slow my site down?',
    a: 'The tag is 11.2 KB gzipped against a 15 KB ceiling our test suite refuses to let us cross, and it loads deferred. The heatmap and replay lanes are separate files that only load if you turn them on.',
  },
  {
    q: 'What does it cost?',
    a: 'Nothing during the beta. Billing is not built yet — when we price it, you will hear it from us before you see it on an invoice.',
  },
  {
    q: 'Who is behind this?',
    a: 'A small team that got tired of handing owners a dashboard and wishing them luck. We are new. There are no logo walls and no invented testimonials on this page for a reason — judge the product.',
  },
];

/* ─────────────────────────── the ask ─────────────────────────── */

export const CTA = {
  heading: 'Your first briefing is one invite away.',
  body:
    'We open seats as we go. Install the tag and the first briefing lands the next morning at 06:00 UTC.',
  fine: 'Free during beta · No credit card · We write when a seat opens',
  demo: 'Or look at a real funnel first — no signup.',
};
