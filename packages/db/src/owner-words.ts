/**
 * OWNER WORDS — the one place an owner-facing label is spelled (docs/GLOSSARY.md, binding, 2026-10-15).
 *
 * Every room, group, traffic source, action, evidence label and metric an owner reads is named here,
 * and only here: screens, the site, emails and the MCP tool descriptions import from this module
 * rather than typing the word again. That is the root fix for one thing carrying six names.
 *
 * ADDING A WORD. A new owner-facing term goes into docs/GLOSSARY.md FIRST (the term, the owner's own
 * word for it with evidence, and why), then here. apps/web/tests/glossary-guard.test.ts fails when a
 * word in this module is missing from the glossary, and when a banned word (BANNED below) appears in
 * owner copy — so a new term is flagged in CI, never shipped silently.
 *
 * The bracket rule (D6): plain word first, the industry term in brackets ONLY where an owner meets it
 * in other tools or from an agency (Google's own words, Core Web Vitals, direct, bounce, backlinks,
 * rage clicks, sessions). Our internal words get no brackets — they do not appear at all.
 */

import { FREE_SCAN_PAGES } from './free-scan';
import { SIGN_IN } from './sign-in-words';

type Room = { menu: string; heading: string; subtitle?: string; note?: string };

/** D8: menu label (≤ 15 chars: sidebar and the mobile top bar) · page heading (≤ 30) · subtitle. */
export const ROOMS = {
  home: { menu: 'Home', heading: 'Home' },
  insights: { menu: 'What to do', heading: 'What to do' },
  // CVL-916 (owner, 13 and 15 Nov 2026): the room where an owner watches a job worked through. Shown per site, by its switch.
  desk: { menu: 'AI at work', heading: 'AI at work' },
  live: { menu: 'Live', heading: 'Live' },
  errors: { menu: 'Errors', heading: 'Errors' },
  health: { menu: 'Site health', heading: 'Site health' },
  friction: { menu: 'Stuck spots', heading: 'Where people get stuck', subtitle: 'Clicks that did nothing, repeated clicks, errors' },
  analytics: { menu: 'Traffic', heading: 'Traffic' },
  funnels: { menu: 'Funnels', heading: 'Funnels', subtitle: 'Where visits drop off on the way to buying' },
  paths: { menu: 'Journeys', heading: 'How people move', subtitle: 'The routes people take through your site' },
  pageTypes: { menu: 'Your pages', heading: 'Your pages' },
  sessions: {
    menu: 'Recordings',
    heading: 'Recordings of visits',
    subtitle: 'Watch what people did on your site',
    // D18 superseded 2026-10-20 (owner): every visit is recorded, up to the per-site daily safety net REPLAY_SITE_DAY_CAP;
    // CVL-447 (owner 2026-10-22, usage-counters replayPolicy): it pauses past twice the plan until the 1st.
    // Settings › Record every visit (capture-store problems_only) turns it down.
    note: 'Visits are recorded on every plan, short ones too, up to a safety limit of 50,000 new recordings per site per day. Some visits arrive without one; the Recordings room shows how many of your last 1,000 have one. Recording pauses once you pass twice your plan’s visits and starts again on the 1st. To keep only the visits that matter, turn off Record every visit in Settings.',
  },
  seo: { menu: 'SEO', heading: 'SEO' },
  // CVL-540 (owner 2026-10-27, GLOSSARY D33): the SEO reports page.
  seoReports: { menu: 'SEO reports', heading: 'SEO reports', subtitle: 'Type any website and get its full SEO report' },
  swaps: { menu: 'Try a change', heading: 'Try a change', subtitle: 'Test new wording or layout on your site' },
  tasks: { menu: 'Tasks', heading: 'Tasks' },
  digests: { menu: 'Email updates', heading: 'Your email updates', subtitle: 'The Monday report, plus a daily email if you want one' },
  // CVL-519 (owner grill 2026-10-27, G2): the Site reviews page, a menu line under Home.
  reviews: { menu: 'Site reviews', heading: 'Site reviews', subtitle: 'What to fix, why, what it is worth and how we will check it' },
  alerts: { menu: 'Alerts', heading: 'Alerts' },
  connections: { menu: 'Accounts', heading: 'Your connected accounts' },
  destinations: { menu: 'Send data', heading: 'Send your data', subtitle: 'To your other tools' },
  connectedApps: { menu: 'AI apps', heading: 'AI apps' },
  settings: { menu: 'Settings', heading: 'Settings' },
  // CVL-388 S7: tabs inside a place (internals/places.js) until their slices rebuild them.
  heatmaps: { menu: 'Heatmaps', heading: 'Heatmaps' },
  install: { menu: 'Install', heading: 'Install' },
  developer: { menu: 'Developer', heading: 'Developer' },
  billing: { menu: 'Plans & billing', heading: 'Plans & billing' },
} as const satisfies Record<string, Room>;

/** CVL-388 S7: the shell and the Look C blocks (filter bar, phone bar, to-do rows). */
export const SHELL = {
  phones: 'Phones',
  computers: 'Computers',
  phonesAndComputers: 'Phones & computers',
  allSources: 'All sources',
  filters: 'Filters',
  more: 'More',
  visits: 'Visits',
  stuckClicks: 'Stuck clicks',
  atStake: 'At stake',
  earlySignal: 'Early signal',
  showMe: 'Show me',
  watchVisits: 'Watch visits',
  doItWithYourAi: 'Do it with your AI',
  contentBriefs: 'Content briefs',
  fix: 'Fix',
  grow: 'Grow',
  goodNews: 'Good news',
  close: 'Close',
  // Owner, 17 Nov: the menu folds to its icons on AI at work.
  menuCollapse: 'Collapse the menu',
  menuOpen: 'Open the menu',
} as const;

/** CVL-388 S9: What to do's tabs, states and marks (packages/db/src/todos-read.ts). */
export const TODO_WORDS = {
  toDo: 'To do',
  goodNews: 'Good news',
  fixed: 'Fixed',
  hidden: 'Hidden',
  later: 'Later',
  notAProblem: 'Not a problem',
  // Owner 2026-10-18 (S9-4): the button says "I fixed it"; the state reads "Fixed — checking" until the
  // check confirms it (Confirmed fixed) or it returns (Came back).
  fixClaimed: 'I fixed it',
  // CVL-480 item 4: the to-do changed elsewhere (a member, an AI app, a check) and no longer offers the mark pressed.
  markChanged: 'This to-do changed since you opened it, so that mark no longer applies. It now shows where it stands.',
  fixChecking: 'Fixed — checking',
  confirmedFixed: 'Confirmed fixed',
  cameBack: 'Came back',
  checksDelayed: 'Checks delayed',
  // IR-2: Found on Google shows a few at a time; the rest wait, said so they never read as dropped.
  waitingTurn: 'waiting its turn',
  backToDo: 'Back to To do',
  // S9-1: one to-do opened, in plain words, and the AI hand-off as a secondary control.
  whatsWrong: 'What’s wrong',
  where: 'Where',
  theChange: 'The change',
  howWeCheck: 'How we’ll check',
  // CVL-388 S13a: what the check last found and when it runs next (todos-check.ts).
  lastChecked: 'Last checked',
  stillThere: 'still there',
  notFound: 'not found',
  nextCheck: 'Next check',
  checkDidntRun: 'The last check didn’t run',
  tryAgain: 'We’ll try again; nothing changes until it does.',
  fixClaimedNote: 'You said you fixed it; the next check confirms it.',
  crawlClaimedNote: 'You said you fixed it; the next crawl confirms it.',
  confirmedNote: 'the check no longer finds it',
  cameBackNote: 'the check found it again',
  // CVL-388 S13b (grill Q8): Worked — did the confirmed fix move its rate, read once 28 days after against before
  // (rule: worked-threshold-research.md, 2026-10-20). Never "the fix caused it": a before-and-after reading.
  worked: 'Worked',
  noClearChange: 'No clear change yet',
  gotWorse: 'Got worse',
  tooFewToTell: 'Too few visits to tell yet',
  rateRose: 'the rate rose from',
  rateFell: 'the rate fell from',
  afterTheFix: 'after the fix',
  workedNotATest: 'This compares the days before and after; other changes in those weeks move it too.',
  workedOn: 'we compare the 28 days after the fix with the days before on',
  askAi: 'Ask your AI assistant to do this',
  askAiHelp: 'Copies instructions for an AI app connected to Convertlyft.',
  urgent: 'Needs you now',
  // S9-1: the panel's evidence button says where it goes.
  seeSiteAudit: 'See it in Site audit',
  seeError: 'See the error',
  // CVL-388 What to do rework: the one error to-do opens Errors with all of them.
  seeErrors: 'See them in Errors',
  seeHeatmap: 'See the heatmap',
  watchVisits: 'Watch these visits',
  watchRecording: 'Watch the recording',
  // S9-4: the rest of the evidence buttons, each saying where it goes.
  seeThemSiteAudit: 'See them in Site audit',
  seeStep: 'See this step in Funnels',
  seePage: 'See this page', // CVL-388 S15b: opens the page's Page detail (Traffic › Pages)
  seeEnds: 'See where visits end',
  watchRecordings: 'Watch these recordings',
  seeScroll: 'See how far people scroll',
  // S9-3: the owner's own to-do (the board folded in here).
  addTodo: 'Add a to-do',
  addTodoLabel: 'What needs doing',
  addTodoSave: 'Add',
  yourTodo: 'Your own to-do',
  // S9-4: a to-do a screen added for the owner (not typed by them) says which screen.
  addedHealth: 'Added from Site health',
  addedAsk: 'Added from Ask',
  addedDesk: 'Added from AI at work', // CVL-916
  // CVL-388 element crop (owner's top ask, 2026-10-20): the picture of the clicked element, under the instruction.
  evidence: 'What people clicked',
  cropCaption: (date: string, before: boolean) =>
    `The page as photographed on ${date}${before ? ', before these clicks' : ''}, marked where people clicked. Not a frame of one visit.`,
} as const;

/**
 * CVL-388 What to do rework (owner-decided 2026-10-19): the five groups a to-do sits in, by what is at stake —
 * never by the room its number came from. Lost is named by the site's own result (RESULTS.headline); a site whose
 * type we do not know reads "Lost results" and is asked what it sells (knowTheType, a Set-up to-do).
 */
export const TODO_GROUPS = {
  lost: { shop: 'Lost sales', service: 'Lost enquiries', lead_gen: 'Lost enquiries', saas: 'Lost sign-ups', content: 'Lost sign-ups', unknown: 'Lost results' },
  broken: 'Broken',
  google: 'Found on Google',
  setup: 'Set-up',
  good: 'Good news',
  yours: 'Yours',
  knowTheType: 'Tell us what your site sells so we can name your results',
} as const;

/** D9: the sidebar groups, in order. */
/** CVL-388: keep your own visits out (Home asks once; one tap marks this device with the signed link). */
export const KEEP_OUT = {
  title: 'Keep your own visits out',
  why: 'Your own visits to your site are counted like a customer’s. Mark each device you use, and they stop counting.',
  ask: 'Are your own visits in these numbers?',
  markThis: 'Keep this device out',
  notNow: 'Not now',
  waiting: 'Your site is open in a new tab. As soon as a visit from it reaches us, this says so.',
  kept: 'This device is kept out',
  lastSeen: 'last seen',
  undo: 'Undo',
  failed: 'This device was not marked. Try again.',
} as const;

/** CVL-906 (owner 13 Nov): our Chrome extension on AI apps and Site audit. Only what its store listing says (title and
 *  `what` are the published package's name and description): no count, no rating. chrome-extension-906.test.ts pins it. */
export const CHROME_EXTENSION = {
  name: 'Chrome extension',
  title: 'Convertlyft – Free SEO & AI Agent Check',
  what: "Free checks of the page you're on: SEO, AI crawlers and llms.txt, tags and speed, plus a full site audit. No account.",
  step1: 'Add it to Chrome.',
  install: 'Add to Chrome',
  step2: 'Optional, for its My site tab: make a read-only token on the Developer page and paste it there.',
  makeToken: 'Make a read-only token',
  hint: 'Check any page while you browse, with our free Chrome extension.',
} as const;

/** CVL-910 (owner 14 Nov, "Proceed with 1-4"): "What they did" on AI apps, under the connected apps: the newest things
 *  each connected AI app asked Convertlyft for on this site, in the tool's own title. `about` and `empty` take the
 *  list's real limit and days from the server. ai-app-activity-910.test.ts pins it. */
export const AI_DID = {
  heading: 'What they did',
  about: 'The newest {limit} things your AI apps asked Convertlyft for on this site, from the last {days} days. It shows what each app asked for, not the answer it got.',
  empty: 'Nothing in the last {days} days. What your AI apps ask Convertlyft for on this site will be listed here.',
  failed: 'We could not read what your AI apps did, so we cannot say.',
  tryAgain: 'Try again',
  noWords: 'Asked Convertlyft for something we have no words for yet',
  refused: 'Refused',
  didNotFinish: "Didn't finish",
} as const;

export const GROUPS = {
  today: 'Today',
  problems: 'Problems',
  visitors: 'Visitors',
  grow: 'Grow',
  keepTrack: 'Keep track',
} as const;

/** D2: the counting units. */
export const UNITS = {
  visit: 'visit',
  visits: 'visits',
  person: 'person',
  people: 'people',
  visitorsColumn: 'Visitors',
  pageViews: 'Page views',
  timeOnSite: 'Time on site',
  leftAfterOnePage: 'Left after one page (bounce)',
  shopifySessionsNote: '(Shopify calls these sessions)',
} as const;

/** CVL-388 S16: the Funnels room's words (GLOSSARY.md FUNNEL_WORDS). */
export const FUNNEL_WORDS = {
  mainFunnel: 'Main funnel',
  // CVL-388 S16: step 1 of a funnel that counts every visit Home counts.
  visited: 'Visited',
  // A page-group step's evidence: its busiest page (Pane 4 QA-075).
  heatmapOfBusiest: 'Heatmap of your busiest',
  visitsOn: 'Watch recorded visits on',
  noPageYet: 'No page of this kind had visits in this range, so there is none to open yet.',
  mainFunnelNote: 'Your main funnel is set up for you from your site type. To count other steps, make your own.',
  makeYourOwn: 'Make your own',
  needsFixing: 'Needs fixing',
  needsFixingNote: 'These funnels use something your site has never sent, so they can’t count anyone. Fix the step or delete the funnel.',
  editIt: 'Edit it',
  gotInTouch: 'Got in touch',
  // CVL-889 S5: a step's door to the visits behind its "Did not go on".
  whoStopped: 'Who stopped here?',
  // Review #2508: beside a stored count, the list of who stopped is read now.
  stoppedListNow: 'The list below is read now, so a visit marked since then (as a likely bot, or as one of your own) can be in one and not the other.',
  perVisit: 'Each visit counted on its own; a journey that spans two visits isn’t joined.',
  // CVL-388 S17: a count read from the days stored overnight (funnel_daily); medians are not kept per day.
  storedDays: 'Counted overnight; today so far is added live.',
  tooBig: 'This site is too big to count funnels live. Saved funnels are counted overnight for the last 90 days, with all devices together.',
  // CVL-769: a saved funnel whose days are not all stored yet; {time} is the night run's start (03:00 UTC) in the site's zone.
  pendingTomorrow: 'This funnel’s past days are counted tomorrow, from 03:00 UTC ({time} your time). This site is too big to count them live.',
  pendingToday: 'This funnel’s past days are counted today, from 03:00 UTC ({time} your time). This site is too big to count them live.',
  tooSlow: 'This range took too long to count. Nothing is lost; try a shorter date range.',
  // CVL-388 Funnels left list: each row's rate from the days stored once a night (funnel_daily).
  listRates: 'Finished, of every 100 who started',
  daysTo: 'days to',
  dayTo: 'day to',
  countedTonight: 'counted tonight',
  funnelMenu: 'Funnel',
  // [removed when published: a note that named a real site or a private business detail]
  workedOut: 'Worked out',
  suggestPending: 'Suggestions for a site this busy are worked out overnight. They will be here tomorrow.',
  // CVL-821 (owner pick a, 7 Nov; words the Builder's, Orch OK): how a step's page filter matches, in the step editor.
  stepPages: 'Pages',
  matchContains: 'Address contains',
  matchSection: 'This page and the pages under it',
  sectionAddress: 'Page address (optional)',
  // The chart step's title for a section step; {path} the section's page.
  sectionTitle: '{path} and the pages under it',
} as const;

/** CVL-532: why a SaaS or content site's stages are still the shop steps (stage-default.ts; the stage report). */
export const STAGE_STEPS = {
  saas: 'These stages use the shop steps: add to cart and checkout count as Intent. No step set fits a SaaS product yet, so a sign-up or a form sent lands on no stage.',
  content: 'These stages use the shop steps: add to cart and checkout count as Intent. No step set fits a content site yet, so a sign-up or a form sent lands on no stage.',
} as const;

/** D3: the results headline, by the site's stored type (site_types). */
export const RESULTS = {
  shop: { headline: 'Sales', one: 'sale', many: 'sales', did: 'bought', way: 'a way to buy', cta: 'buy button' },
  service: { headline: 'Enquiries', one: 'enquiry', many: 'enquiries', did: 'got in touch', way: 'a way to contact you', cta: 'contact button' },
  lead_gen: { headline: 'Enquiries', one: 'enquiry', many: 'enquiries', did: 'got in touch', way: 'a way to contact you', cta: 'contact button' },
  saas: { headline: 'Sign-ups', one: 'sign-up', many: 'sign-ups', did: 'signed up', way: 'a way to sign up', cta: 'sign-up button' },
  content: { headline: 'Sign-ups', one: 'email sign-up', many: 'email sign-ups', did: 'signed up', way: 'a way to sign up', cta: 'sign-up button' },
  unknown: { headline: 'Sales & enquiries', one: 'sale or enquiry', many: 'sales and enquiries', did: 'bought or got in touch', way: 'a way to buy or contact you', cta: 'buy or contact button' },
} as const;
/** CVL-500 C: what the owner's site is called in a sentence, by its stored type — "your shop" only on a shop. */
export const SITE_NOUN = { shop: 'shop', service: 'business', lead_gen: 'business', saas: 'site', content: 'site', unknown: 'site' } as const;
/** CVL-715: "a sale", "an enquiry": the article that goes with a result word (as insight/rules-shared.ts aOrAn). */
export const aOrAn = (word: string): string => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
/** One site type's result words (RESULTS). */
export type ResultWords = { readonly [K in keyof (typeof RESULTS)['unknown']]: string };

/**
 * CVL-572 place 2: Traffic's example of a goal step that may not reach us (analyticsModel.js noConversions). A known
 * non-shop type names its own result; a shop, or a site whose type is not known (yet), keeps a checkout, as #1803 does.
 */
export const goalExample = (siteType?: string | null): string => {
  const own = siteType && siteType !== 'shop' && siteType !== 'unknown' ? RESULTS[siteType as keyof typeof RESULTS] : undefined;
  return own ? `${/^[aeiou]/.test(own.one) ? 'an' : 'a'} ${own.one}` : 'a checkout';
};

/** "1 in 120 visits bought" — the rate as owners say it; the percentage is shown small beside it. */
export const rateLine = (oneIn: number, did: string): string => `1 in ${oneIn.toLocaleString('en-US')} visits ${did}`;

/** D4: where visits came from, keyed by the stored channel code (apps/web/channel-sql.mjs CHANNEL_CODES). */
export const SOURCES = {
  paid: { label: 'Paid ads', help: 'Visits from an ad click we could match to the ad.' },
  direct: { label: 'Typed or bookmarked (direct)', help: '…or a link from an app that hides where it came from.' },
  organic_search: { label: 'Google & other search', help: 'Visits from a search result that was not an ad.' },
  // Owner decision 2026-10-19 (CVL-388): Traffic shows it as its own row only where a site has such visits.
  organic_shopping: { label: 'Free shopping listings', help: 'Visits from Google’s free product listings, not an ad.' },
  social: { label: 'Social', help: 'Visits from Instagram, Facebook, TikTok and other social sites.' },
  campaign: { label: 'Your campaign links', help: 'Visits from links you tagged for a campaign.' },
  email: { label: 'Email', help: 'Visits from a link in an email.' },
  referral: { label: 'Other websites', help: 'Visits from a link on another site.' },
  llm_referral: { label: 'AI tools (like ChatGPT)', help: 'Visits from a link in an AI answer.' },
  ai_referral: { label: 'AI tools (like ChatGPT)', help: 'Visits from a browser that said it was an AI tool.' },
  // CVL-388 S15a: Traffic's nine sources count the two AI codes as one row.
  ai_tools: { label: 'AI tools (like ChatGPT)', help: "Visits from a link in an AI answer, or from an AI tool's own browser." },
  unknown: { label: "We couldn't tell", help: 'The visit did not say where it came from.' },
} as const;

/** D3 (§3) + D1: what people did, by event key. Search and Add to cart are their own events (form-kind.ts). */
export const ACTIONS = {
  pageview: 'Viewed any page',
  add_to_cart: 'Added to cart',
  checkout_start: 'Started checkout',
  purchase: 'Bought',
  contact_click: 'Tapped to get in touch',
  site_search: 'Searched the site',
  form_start: 'Started a form',
  form_submit: 'Sent a form',
  form_abandon: 'Left a form unsent',
  // D20: shown in the live feed (they stay hidden from the lists).
  web_vitals: 'Speed check',
  resource_error: "A file didn't load",
  exception: 'Something broke on the page',
  // D22: an Email sign-up box (one email field, popup or footer) is not a form.
  signup_seen: 'Saw your email sign-up',
  signup_closed: 'Closed the sign-up popup',
  signup_joined: 'Joined your email list',
} as const;

/** D5: where people get stuck. "rage clicks" stays a search alias. */
export const STUCK = {
  rageclick: 'Clicked again and again (rage clicks)',
  dead_click: 'Clicked and nothing happened',
  dead_swipe: 'Swiped and nothing happened',
  exception: 'Something broke on the page',
  dropOff: 'Dropped off',
} as const;

/** D5: an error's state. "win" merges into Fixed. */
export const ERROR_STATES = {
  new: 'New',
  escalating: 'Getting worse',
  regressed: 'Came back',
  quiet: 'Quiet',
  // CVL-388 S20-4: closed on exposure, not by a fix (error-quiet-close.ts).
  wentQuiet: 'Went quiet',
  resolved: 'Fixed',
  // CVL-388 S20-3: the to-do list's words for a fix (owner ruling 2026-10-18): claimed and still checked, then confirmed.
  fixChecking: TODO_WORDS.fixChecking,
  confirmedFixed: TODO_WORDS.confirmedFixed,
  ignored: 'Ignored',
} as const;

/** CVL-388 S20: the Errors lanes and "How sure are we" (packages/db/src/error-lane.ts). */
export const ERROR_LANES = {
  yours: 'Yours to fix',
  appMaker: 'Tell the app maker',
  cantSee: "Can't see where it came from",
  howSure: 'How sure are we',
  exactSpot: 'We can see the exact spot',
  // CVL-399: the site's own file, but no source map, so not the line in its source.
  fileOnly: 'We can see the file, not the exact line (no source map)',
  whichApp: 'We know which app',
  cantSeeSpot: "We can't see where it came from",
  isThisMine: 'Is this mine?',
  // S20-3: a fix on the clock, and the owner's undo of a join.
  watching: TODO_WORDS.fixChecking,
  stayedFixed: TODO_WORDS.confirmedFixed,
  separate: 'Separate',
  // CVL-763 follow-up (UX review a2#7): where "Tell the app maker" errors come from, in the lane's own words
  // (errorsList: "Code from an app you added, or from the platform your site runs on").
  appMakerSource: 'apps you added or the platform your site runs on',
  // CVL-779 item 2 (0562): our team's grade set the owner (owner_source 'judged').
  judgedBy: 'Checked by our team',
  judgedWhy: 'Our team checked this error and set whose code it is.',
} as const;

/** D5 + D6: speed, plain first, the Core Web Vitals name in brackets. */
export const SPEED = {
  lcp: 'How fast it loads for most visitors (LCP)',
  inp: 'How quickly it reacts to a tap (INP)',
  cls: 'How much the page jumps (CLS)',
  fcp: 'When something first shows (FCP)',
  ttfb: 'How fast the server answers (TTFB)',
} as const;

/** D11: Google's words, translated, the term in brackets. */
export const SEARCH = {
  impressions: 'Times shown on Google (impressions)',
  clicks: 'Clicks from Google',
  ctr: 'Share who clicked (CTR)',
  position: 'Average spot on Google (position)',
  queries: 'Searches (queries)',
  backlinks: 'Links from other sites (backlinks)',
  indexed: 'On Google (indexing)',
  notIndexed: 'Not on Google yet (indexing)',
  aiVisibility: 'Seen in AI answers',
  siteOverview: 'Site overview',
} as const;

/** D10: where a figure came from — the owner's words for measured / indexed / modelled. */
export const EVIDENCE = {
  measured: 'Counted',
  indexedGoogle: 'From Google',
  indexedScan: 'From our scan',
  indexedConsole: 'From your Search Console',
  modelled: 'Estimate',
  smallSample: 'Too few visits to say yet',
  earlySignal: 'Early sign, not certain yet',
  verdict: 'Result',
  window: 'these dates',
} as const;

/** D7 + D12: the to-do list and Ask. */
export const WORK = {
  list: 'What to do',
  item: 'a to-do',
  items: 'to-dos',
  needsYou: 'Needs you',
  order: 'Most important first',
  ask: 'Ask',
  askNew: 'New question',
  aiApps: 'AI apps',
  copyForAi: 'Copy instructions for your AI app',
  writtenByAi: 'Written by AI',
  pullRequest: 'A suggested code change (pull request)',
  brief: 'SEO content brief', // pricing grill 2026-10-17 Q5 (D27): one name everywhere; was "Page plan" (D16)
  tag: 'the tag',
  site: 'site',
  // CVL-664 (Ask S11b): the two presses under a finished answer, each member's own.
  helpful: 'Helpful',
  notHelpful: 'Not helpful',
} as const;

/**
 * CVL-661 Ask S10 (epic CVL-636, owner grill G18/G19/G21, the screens the owner reviewed 2026-10-31): the Ask pane on
 * every page. `{page}`, `{todo}`, `{error}`, `{results}` and `{date}` are filled by the pane (askPane.js fill), never typed.
 */
export const ASK_PANE = {
  newConversation: 'New conversation',
  pastConversations: 'Past conversations',
  yourPast: 'Your past conversations',
  pastEmpty: 'Your past conversations will be listed here.',
  // CVL-770 (4 Nov): GLOSSARY place.cvl_remember's words, AskMemory's own heading; one name for the notes Ask keeps.
  whatAskKnows: 'What Ask knows about this site',
  openFullView: 'Open full view',
  lookingAt: 'Looking at {page}',
  askAbout: 'Ask about {page}…',
  askFollowUp: 'Ask a follow-up…',
  send: 'Send',
  stop: 'Stop',
  footer: 'Ask reads your site’s numbers. It checks every figure.',
  latest: 'Latest',
  starting: 'Starting…',
  thinking: 'Thinking…',
  createThisFunnel: 'Create this funnel',
  funnelReady: 'I’ve set it up for you to check and save.',
  draftingFunnel: 'Drafting the funnel',
  checkingFigures: 'Checking every figure',
  homePage: 'the home page',
  whatAskDid: 'What Ask did',
  markWorking: 'Working',
  markDone: 'Done',
  markStopped: 'Stopped',
  markFailed: "Didn't finish",
  didNotStart: "Ask didn't start. Your question is back in the box, so you can send it again.",
  didNotFinish: "Ask didn't finish this answer.",
  mappedHead: 'Ask about {page}',
  mappedLine: 'Ask reads this page first, then anything else on your site it needs.',
  floorHead: 'Ask about your site',
  floorLine: 'Ask reads your site’s numbers, but not this page yet.',
  helpHead: 'Ask about Convertlyft',
  helpLine: "Ask can't read this page. It can help you with how Convertlyft works here, and answer questions about your site’s numbers.",
  fixFirst: 'What should I fix first?',
  visitorsFrom: 'Where do our visitors come from?',
  leavePages: 'Which pages do people leave on?',
  issuesToday: 'Any issues to address today?',
  mattersMost: 'Which of these matters most?',
  doThis: 'Do {todo} for me',
  leftAt: 'Show me visits that left at {page}',
  costsMe: 'Which of these costs me {results}?',
  stopping: 'Is {error} stopping {results}?',
  notRanking: 'Why is {page} not ranking?',
  // CVL-667 Ask S14: Past conversations (search, rename, delete) and a reopened conversation's dated answers.
  search: 'Search conversations',
  noMatch: 'No conversation matches that.',
  pastFailed: "Past conversations didn't load.",
  tryAgain: 'Try again',
  rename: 'Rename',
  renameLabel: 'Conversation name',
  save: 'Save',
  cancel: 'Cancel',
  remove: 'Delete',
  removeAsk: 'Delete this conversation? It leaves your list.',
  removed: 'Conversation deleted.',
  askedOn: 'Asked {date}',
  noAnswer: 'No answer was written for this question.',
} as const;

/** D13: the site's headline and the line under it. */
export const TAGLINE = {
  headline: "Find out why visitors don't buy, and what to change.",
  sub: "See what's broken on your site, and how to fix it.",
  // D17: page titles (≤ 60 with the brand), and the one-line summary AI apps read (MCP instructions).
  title: "Why visitors don't buy, and what to change",
  aiSummary: "Web analytics that shows why visitors don't buy and what to change",
  recordingsTitle: 'Visit recordings (session replays)',
} as const;

/**
 * CVL-582 S17c: what a read says when its dates reach a month whose raw visits were archived. The .mjs readers
 * (apps/web/rollup-core-sql.mjs archivedLine, archivedSinceLine, archivedComparisonLine) cannot import this module; their
 * words are held equal to these by packages/db/tests/archive-words-s17c.test.ts.
 */
export const ARCHIVE = {
  reaches: "This range reaches {months}. Visits from then are archived, so they can't be counted here. Pick dates after that.",
  since: "Counts from {month} on. Visits before then are archived, so they aren't counted here.",
  firstPurchase: 'First purchase only reads every purchase each person has made, back to {months}, and visits from then are archived. Switch First purchase only off to count this range.',
  comparison: "The period this range is compared with reaches {months}. Visits from then are archived, so there's nothing to compare it with. Pick later dates.",
} as const;

/** D19: what one of the site's own events means (event-meaning.ts EVENT_MEANINGS). Codes unchanged. */
export const MEANINGS = {
  conversion: 'Counts as',
  intent_step: 'A step toward it',
  engagement: 'Shows interest',
  noise: 'Not counted',
} as const;

/**
 * D24: Pricing v2's words (owner preview v5, 2026-10-16). One paid plan whose sizes are steps; the
 * allowances by these names, never "credits". Lanes import them (SEO V1/V2, Distribution V6, V7).
 */
export const PRICING = {
  step: 'step',
  visitsAMonth: 'Visits a month',
  // D27 (owner 2026-10-17): label: value — "Pages scanned: 5,000 a month" (D30, owner 2026-10-24: was "Pages of your
  // site scanned"; competitor audits spend the same allowance, so it no longer says "of your site"),
  // "Google rankings tracked: 150 keywords (checked daily)", "Track your competitors: 6 (checked monthly)".
  pagesScanned: 'Pages scanned',
  aMonth: 'a month',
  keywordsTracked: 'Google rankings tracked',
  keywordsUnit: 'keywords',
  checkedDaily: 'checked daily · positions 11–100 every 2 weeks', // S35: top 10 daily, positions 11–100 every 2 weeks
  checkedWeekly: 'checked weekly · positions 11–100 every 2 weeks', // Free: top 10 weekly (Q6); S35: 11–100 every 2 weeks
  checkedMonthly: 'checked monthly', // competitors (grill Q7: the check refreshes every 30 days)
  pagePlans: 'SEO content briefs', // D27: was "Page plans a month"; "SEO content briefs: 2 a month"
  competitorsWatched: 'Track your competitors', // D27: the owner's own edit; "Track your competitors: 5" on Free (pricing-v2.ts)
  fixDrafts: 'Fix drafts a month', // D27: not offered right now — on no pricing page or allowance list
  autoScale: 'Auto-scale',
  moveUp: 'Move up a step',
  moveDown: 'Move down a step', // V5 auto-scale emails and Billing (2026-10-16)
  refills: 'Refills on the 1st',
  talkToUs: "Let's talk",
  neverStops: 'Tracking never stops',
  noSurprises: 'No surprise bills',
  everything: 'Everything on every plan',
  leaveAnyTime: 'Leave any time',
  recommended: 'Recommended', // CVL-787 D1 (owner 3 Nov): the tag beside it
  everyPlanIncludes: 'Every plan includes', // CVL-787 VS4: /pricing's list of what every plan has
  hostedEu: 'Data hosted in the EU (Germany)', // CVL-787 (owner 3 Nov, verbatim)
  howDoIPay: 'How do I pay?', // CVL-787 VS4: /pricing's billing question
  billing: 'Pay by card (Stripe). An invoice is emailed each month. Cancel anytime; you keep Pro until the period ends.', // owner 3 Nov, verbatim
  notReady: 'Not ready?', // CVL-787 VS4: the closing band, before "Run a free scan"
  questions: 'Questions?', // CVL-787 VS4: the closing band, before the support address
} as const;

/**
 * CVL-640 (owner 2026-10-31; the owner approves the exact words before merge): the reverse trial, said where it is true.
 * Only a NEW DIRECT account gets it (plan-overrides.ts startReverseTrial: never a store install, a paying account, one
 * that had an override, or one adding a second site), so every public line is about signing up here. 14 days is
 * [removed when published: a note that named a real site or a private business detail]
 * nothing is charged and the account is on Free after it, unless the owner chooses Pro.
 * THE FLAG: /pricing says its line only while CVL_REVERSE_TRIAL=1, but the home page and /start are static files that
 * cannot read it. Turning CVL_REVERSE_TRIAL off means removing the home and /start lines in the same deploy.
 */
/**
 * The app's welcome note on a reverse trial, once (PromoNotice). `until` is the end day, in the reader's time zone. Its own
 * export so the app's bundle carries this line alone, not TRIAL's page lines (scripts/ci/bundle-budget.mjs).
 */
export const TRIAL_WELCOME = (until: string) => `You're on Pro at 10,000 visits a month, free for 14 days (until ${until}). After that you stay on Free unless you choose Pro.`;

export const TRIAL = {
  /** /start, under the sign-up form's launch line ("Start free. No card needed.", owner Q36 = A). */
  signup: 'Your new account starts on Pro at 10,000 visits a month, free for 14 days. After that it stays on Free unless you choose Pro.',
  /** The home page hero's fine print, before "No card needed"; also /pricing's line under the Pro button (CVL-787 VS4). */
  home: 'Sign up here and get Pro, 10,000 visits a month, free for 14 days',
  /** /pricing's opening line, while CVL_REVERSE_TRIAL is on. */
  pricing: 'Sign up here and your new account starts on Pro at 10,000 visits a month, free for 14 days. No card needed. After that it stays on Free unless you choose Pro.',
  /** CVL-787 D1 (owner 3 Nov: the trial "isn't shouted enough"): /pricing's tag beside "Pro". */
  chip: '14 days free · No card needed',
  /** CVL-795 (owner 5 Nov, option A): beside the trial on home, /plugins, /product, /how-it-works and /start; a store install gets no trial. */
  shopifyInstall: 'Installing from the Shopify App Store? Your store starts on Free, and any paid plan is billed through Shopify.',
  /** The app's welcome note (TRIAL_WELCOME). */
  welcome: TRIAL_WELCOME,
} as const;

/**
 * CRO-1 (owner, 3 Nov 2026: "reduce friction, increase conversion and sign ups"): /start's own lines (docs/GLOSSARY.md
 * START_PAGE). The static page repeats them (Home Page/site/start.html, start-form.js), pinned by
 * apps/web/tests/start-page-cro1.test.ts. `free` is pricing-v2.ts FREE_STEP.visits (pinned there, not imported, so
 * no chunk that reads owner words carries the price table), and names no price: the marketing pages name none (Q36).
 */
export const START_PAGE = {
  free: 'Free is up to 5,000 visits a month, with every feature.',
  haveAccount: 'Already have an account?',
  signIn: 'Sign in',
  emailMissing: 'Type your email address first.',
  emailInvalid: 'Check your email address: it should look like you@company.com.',
} as const;

/**
 * D34 (owner grill Q16–Q18, 2026-10-29; CVL-588): above the top step, extra visits up to the monthly limit, which the
 * top step on monthly billing requires. Not in PRICING, which /pricing publishes: the charge is not live yet (flag
 * extra_visits). {top}/{rate}/{limit} are filled by upgradeWords from pricing-v2.ts and the payload.
 */
export const EXTRA_VISITS = {
  monthlyLimit: 'Monthly limit',
  changeLimit: 'Change limit',
  limitHelp: 'Above {top} visits, extra visits cost {rate} per 1,000. Your bill never goes above this limit.',
  limitShown: 'Monthly limit: {limit} a month',
  limitNeeded: 'A monthly limit is needed on the {top} step.',
  limitBelowPrice: 'Your monthly limit of {limit} is below this plan’s price of {price}.',
  limitEmailSubject: 'Set a monthly limit for extra visits',
  limitEmailCovers: 'Your plan covers {top} visits a month. Visits above that are billed as extra visits at {rate} per 1,000, never more than the monthly limit you set.',
  limitEmailNothing: 'Until you set one, nothing extra is charged.',
  limitEmailButton: 'Set your monthly limit',
  // CVL-592 (S8): /pricing above the top step, the billing meter, the meter_over line and the 80% email.
  howBilling: 'How billing works',
  howBillingExample: '{visits} visits in a month on the {top} step is {price} for the plan plus {extra} extra visits at {rate} per 1,000: {total}, never more than the monthly limit you set.',
  faqAbove: 'Visits above {top} are extra visits, at {rate} per 1,000, on monthly billing. Your bill never goes above the monthly limit you set, and every visit is still counted.',
  extraVisitsLine: 'Extra visits this month: {n} above {top}',
  limitNotSet: 'Monthly limit: not set. Until you set one, nothing extra is charged.',
  yearlyNotice: 'Above {top} visits, extra visits need monthly billing.',
  meterOverExtra: 'Visits above {top} are extra visits at {rate} per 1,000, never more than your monthly limit of {limit}.',
  meterOverNoLimit: 'Visits above {top} are extra visits at {rate} per 1,000. Set a monthly limit: until you do, nothing extra is charged.',
  limit80Subject: 'Your visits have reached 80% of your monthly limit',
  limit80Lead: 'This month, {visits} visits on the {top} step come to {bill} of your {limit} monthly limit, with extra visits at {rate} per 1,000.',
  limit80Note: 'Charging stops at your limit, and every visit is still counted.',
  /** CVL-590: the line on the month's own invoice (extra-visits-job.ts); {month} as "October 2026". */
  invoiceLine: 'Extra visits, {month}: {extra} above {top} at {rate} per 1,000',
  invoiceLineCapped: 'Extra visits, {month}: {extra} above {top} at {rate} per 1,000, held to your monthly limit of {limit}',
} as const;

/**
 * D25: what each form on a site is for (Page types PT25 + Forms S1, owner 2026-10-16). Add to cart,
 * Filters, Country/language picker and Calculator are "not a form": never counted as Started / Sent / Left unsent.
 */
export const FORM_PURPOSES = {
  newsletter: 'Newsletter',
  lead: 'Lead',
  contact: 'Contact',
  signup: 'Sign-up',
  login: 'Log-in',
  checkout: 'Checkout',
  search: 'Search',
  cart: 'Add to cart',
  filter: 'Filters',
  picker: 'Country/language picker',
  calculator: 'Calculator',
  other: 'Other',
} as const;

/**
 * CVL-405 + owner Q21 (grill 10-17): Page detail's forms block — the forms moved there from Traffic's "What people
 * did", counted by the same rule (a form named Contact, Lead or Sign-up), in visits. {n}/{s}/{l} are filled in.
 */
export const PAGE_FORMS = {
  title: 'Forms on this page',
  form: '{name} form',
  line: '{n} started · {s} sent · {l} left unsent',
  // CVL-521 (b): under the list; the figures are visits (pages-sql.mjs counts one per visit and form).
  caption: 'Counted in visits, not times: a visit that sends a form twice counts once.',
  none: 'No visit started a Contact, Lead or Sign-up form on this page in these days.',
} as const;

/**
 * CVL-388 S38: the in-app upgrade prompts (GLOSSARY.md "UPGRADE"). Only at a true limit, with the number; no price,
 * no credits, never that recording stops. CVL-447 (owner 2026-10-22): past twice the plan's visits recording pauses until the 1st,
 * and the line says so with the day it starts again. `{name}` is filled by upgradeWords.
 */
export const UPGRADE = {
  upgrade: 'Upgrade',
  askOwnerChip: 'Ask the owner',
  askOwner: 'Ask the owner to move up a step',
  kwCount: '{used} of {limit} keywords tracked',
  kwLimit: "You're tracking {limit} of {limit} keywords. {next} on the next step.",
  kwButton: 'Track {more} more',
  briefLimit: 'All {limit} SEO content briefs for {month} are used. Refills on the 1st, or {next} a month on the next step.',
  briefButton: 'Get {next} briefs a month',
  visitsOver: 'Your account has had {used} visits this month, past your {quota}. Every visit is still counted. Recording carries on up to {twice} visits, then pauses until the 1st.',
  recordingPaused: 'Recording is paused until {restart}: your account has had {used} visits this month, more than twice your plan’s {quota}. Visits keep counting, and everything else works as usual.',
  visitsNext: '{next} visits a month on the next step.',
} as const;

/** An UPGRADE line with its numbers: a number reads "1,234"; a name the caller left out stays visible as {name}. */
export function upgradeWords(line: string, vars: Record<string, string | number>): string {
  return line.replace(/\{(\w+)\}/g, (all, k: string) => {
    const v = vars[k];
    return v === undefined ? all : typeof v === 'number' ? v.toLocaleString('en-US') : v;
  });
}

/** D23: what a watch alert says when it clears. Not "Fixed" — that is an error the owner marked fixed (ERROR_STATES). */
export const ALERTS = {
  cleared: 'Back to normal',
} as const;

/** "Counts as a sale" / "Counts as an enquiry" — the conversion meaning in the site type's word (D3). */
export const countsAs = (one: string): string => `${MEANINGS.conversion} ${/^[aeiou]/i.test(one) ? 'an' : 'a'} ${one}`;

/**
 * Words that never reach owner copy (GLOSSARY.md "Never on an owner screen"), each with what to say
 * instead. The guard test scans owner surfaces for them; developer screens are exempt. A bracketed
 * industry term after a plain word — "(direct)", "(rage clicks)" — is the bracket rule, not a breach.
 */
export const BANNED: Readonly<Record<string, string>> = Object.freeze({
  conversion: 'a sale, an enquiry or a sign-up (RESULTS)',
  conversions: 'sales, enquiries or sign-ups (RESULTS)',
  session: 'visit',
  sessions: 'visits',
  finding: 'a to-do',
  findings: 'to-dos',
  insight: 'a to-do',
  insights: 'to-dos',
  opportunity: 'a to-do',
  opportunities: 'to-dos',
  modelled: 'Estimate',
  unattributed: "We couldn't tell",
  referral: 'Other websites',
  engagement: 'time on site / what people did',
  verdict: 'Result',
  receipt: '(drop it)',
  digest: 'Email updates',
  digests: 'Email updates',
  friction: 'Stuck spots / Where people get stuck',
  swaps: 'Try a change',
  'names the fix': TAGLINE.title,
  // D24a (Pricing v2 V2): named allowances replace credits on owner screens; the baseline ratchets the rest out.
  credit: 'the allowance by name (PRICING) — e.g. an SEO content brief',
  credits: 'the allowances by name (PRICING): SEO content briefs, keywords, competitors',
});



/**
 * The SEO room's own words (SEO marginal gains epic, owner-approved 2026-10-15; GLOSSARY.md "SEO room").
 * Appended by the SEO lane; the glossary lane keeps the tables above.
 */
export const SEO_ROOM = {
  whyItMatters: 'Why it matters',
  howToFix: 'How to fix',
  writeTheFix: 'Write the fix',
  copyForDeveloper: 'Copy for your developer',
  checkAgain: 'Check again',
  checkingAgain: 'Checking…', // CVL-482 3.6: Check again while it runs (checkingNow below is Rankings' 'checking now')
  onPurpose: 'Not a problem', // CVL-388 S3: Not a problem replaces SEO's "on purpose" (GLOSSARY.md)
  onPurposeHere: 'Not a problem here', // CVL-398 (0459): this page only
  notAProblemHere: 'Not a problem on this page',
  thisIsWrong: 'This is wrong', // CVL-461 S25b (owner Q59): Not a problem, plus the finding sent to us to check the checker
  onPurposeList: 'Not a problem',
  youFixIt: 'You can fix this yourself: write the fix below, then paste it into your site editor.',
  developerFixesIt: 'Usually a change for whoever builds your site.',
  youFixItEditor: 'You can fix this yourself in your site editor.',
  notAProblemLine: 'Nothing to fix: a note about the check itself, or a page meant to be this way.',
  waitingForYou: 'Waiting for you',
  customersIn: 'Your customers are in',
  pickedFromAddress: 'We picked this from your address',
  pickCountry: 'Pick the country most of your customers are in.',
  // CVL-881: by setup ①'s Continue, while it waits for the country (a .ai or .com address gives no guess).
  countryNeeded: 'Pick a country to continue.',
  oneQuestion: 'One question before we find your keywords: are your customers in',
  yes: 'Yes',
  change: 'Change',
  whereSearch: 'Where do your customers search?',
  howSearch: 'How do they search?',
  onPhones: 'On phones',
  onPhonesWhy: 'Most people search on their phone. Google can show different results on phones than on computers.',
  onComputers: 'On computers',
  onComputersWhy: 'Pick this only if most of your customers search from a work computer.',
  recommended: 'Recommended',
  changeAnytime: 'You can change this anytime in Country & devices.',
  brandNames: 'Your brand names',
  brandNamesWhy: 'so searches for you aren’t counted as new keywords',
  backToSetup: 'Back to SEO setup',
  menuOverview: 'Overview',
  menuPlans: 'Content briefs', // owner D27 2026-10-20: one name everywhere; was Page plans
  menuDrafts: 'Drafts',
  menuRankings: 'Rankings',
  menuKeywords: 'Keywords',
  menuCompetitors: 'Competitors',
  menuSiteAudit: 'Site audit',
  menuResearch: 'Research',
  countryDevices: 'Country & devices',
  researchKeywords: 'Keywords',
  researchDomain: 'Domain',
  researchBacklinks: 'Links from other sites (backlinks)',
  researchAi: 'Seen in AI answers',
  indexingTab: 'On Google (indexing)',
  // Owner 2026-10-19 (Rankings, "keep it simple"): tracking, first checks, plain columns, the keyword page.
  track: 'Track',
  tracked: 'Tracked',
  ranksAt: 'ranks',
  checkingNow: 'checking now',
  firstCheck: 'first check',
  addedAndTracked: 'These are added and tracked. Each gets a free first check now.',
  howHard: 'How hard',
  easy: 'easy',
  medium: 'medium',
  hard: 'hard',
  changeColumn: 'Change',
  gscPosition: 'Search Console position',
  whereYouRank: 'Where you rank',
  yourPage: 'Your page',
  whoRanksAbove: 'Who ranks above you',
  whatToDo: 'What to do',
  writeTheChange: 'Write the change',
  hardToWin: 'Hard to win',
  addToPlans: 'Add to Content briefs',
  howWritten: 'How this was written', // brief drawer: what was written, from what, what the check changed (owner 2026-10-20)
  makeBriefAgain: 'Make this brief again',
  competitorsUsed: '{used} of {limit} used across your sites', // CVL-482 1.4 (owner Q3, Q11): the account's one competitors allowance
  competitorsWhere: '({here} here, {other} on your other sites)', // CVL-482 3.3: where the allowance is used
  competitorsAllHere: '(all here)',
  addedNotSeen: 'Added, not seen in your checked searches yet', // CVL-482 1.5: a pinned site no check has seen yet
  competitorAddUses: 'Uses 1 of your {limit} competitors across your sites ({used} used now).', // CVL-482 3.6: + Add competitor, before the press
  checkedEvery4Weeks: 'checked every 4 weeks until it shows up', // CVL-482 1.13 (Q16): two deep checks in a row missed it; read every 28 days
  // CVL-872 (owner Q-872up1/up2/up3): the button opens Stripe's checkout for one top-up pack; paid, it lands on Billing.
  buyPages: 'Buy more pages',
  // CVL-872 (owner Q-872b-place b1): Site audit's header, a crawl cut at its page limit that found more than the pages left.
  foundMoreOne: 'It found 1 more address it did not read.',
  foundMore: 'It found {n} more addresses it did not read.',
  pagesWontCover: 'This month\'s pages left ({left}) will not cover them. Buy more pages, then crawl again with a higher page limit.',
  // CVL-872 (owner Q-872copy2): a crawl retired after its last automatic restart (the spider's reason restart-limit).
  restartLimitTitle: 'Our crawler stopped 3 times while reading your site, so this crawl did not finish.',
  restartLimitText: 'Start it again from Site audit.',
} as const;

/**
 * CVL-482 1.10 (owner Q4, 2026-10-24): what an SEO room cell says when it has no figure, so every empty cell says
 * why. "—" means no change and nothing else; a real 0 shows 0. {date} is filled in by the screen.
 */
// CVL-1019 (owner Q76, 26 Nov 2026): Google refused the connected account on this Search Console property (403, "User does
// not have sufficient permission for site …"; packages/db/src/gsc-refused.mjs). The reason and the next step, one text in
// every place: the room's Overview moves and Keywords (cell and card), the MCP's Search Console step, GLOSSARY, the app
// stills. No customer or property name. Working text: the owner picks the final words, a change here only.
export const GSC_REFUSED = {
  title: 'Search Console refused the connected account.',
  text: 'Google says the Google account connected here does not have permission for this site in Search Console. In Search Console, check that this account is still a verified owner or a user of exactly this site, or reconnect with an account that is.',
} as const;

export const SEO_EMPTY = {
  notReadYet: 'not read yet',
  readNext: 'Read on the next check, {date}',
  beyondTop10: 'beyond top 10',
  notInTop100: 'not in top 100',
  noVolumeYet: 'no search volume yet',
  // CVL-482 live fix 2: Keywords' How hard and Search Console position (the 10-25 walk found them bare "—").
  noDifficultyYet: 'no difficulty score yet',
  notInSearchConsole: 'not in Search Console yet',
  // Review e (2026-10-25): connected, and Search Console's daily read failed before any number arrived (Keywords'
  // position cell, the Overview's moves); never "not in Search Console yet" or "no page is slipping" then.
  gscReadFailed: 'Search Console’s last daily read did not finish.',
  noPageYet: 'no page yet', // CVL-482 Slice 3: Keywords' Page for a search no page targets (was a bare "—")
  noSource: 'no source recorded', // Review i: Keywords' Source when the row names no source the room knows (was blank)
  notARival: 'not a rival here',
  // CVL-482 final walk (10-26): Rankings' Change and URL were blank cells. Each says only what the row proves.
  noPositionToCompare: 'no position to compare', // Change: this check or the one before found no position (deltaOf)
  noPageFound: 'no page found', // URL: the check found no page of the site in the results it read
  noPageRecorded: 'no page recorded', // URL: a position with no result address stored
  scored: 'scored {date}',
  tableLine: 'Sites that share at least 2 of your buying searches',
  noChange: '—',
  // CVL-482 3.2 (owner Q3): the line over Rankings' competitor columns, then " · scored {date}".
  howPicked: 'How we picked these: sites that share at least 2 of your buying searches',
} as const;

/**
 * CVL-340 Story 11: the Attribution card in Traffic (docs/EPIC-attribution-module.md; GLOSSARY.md "ATTRIBUTION").
 * Channel words reuse SOURCES; the split ones say paid or free in plain words.
 */
export const ATTRIBUTION = {
  title: 'Visits before a result (attribution)', // CVL-388 S15: not every site sells
  subtitle: 'Every place a buyer came from before they bought or got in touch, and how each result is shared between those visits.',
  channels: {
    paid_search: 'Paid search ads',
    paid_social: 'Paid social ads',
    paid_shopping: 'Paid shopping ads',
    paid_other: 'Other paid ads',
    organic_search: 'Google & other search',
    organic_social: 'Social',
    organic_shopping: 'Free shopping listings',
    email: 'Email',
    ai: 'AI tools (like ChatGPT)',
    referral: 'Other websites',
    campaign: 'Your campaign links',
    direct: 'Typed or bookmarked (direct)',
  },
  models: {
    first: 'First visit',
    last: 'Last visit',
    last_non_direct: 'Last visit that was not direct',
    linear: 'Shared equally',
    position: 'First and last count most (40/20/40)',
    time_decay: 'Recent visits count more',
  },
  modelLabel: 'How to share each result',
  lookbackLabel: 'Count visits up to',
  goalLabel: 'What counts',
  firstOnly: 'First purchase only',
  byPlatform: 'By platform',
  bySource: 'By source only',
  tileCounted: 'Results counted',
  tileRevenue: 'Revenue shared out',
  tileCameBack: 'Came back before buying',
  tileVisits: 'Visits before buying',
  tileDays: 'Days before buying',
  compareTitle: 'Every way of sharing it',
  // CVL-388 S15a: the card shows the chosen model; the comparison of all six is one press away.
  seeAllModels: 'See all models',
  oneModel: 'Show one model',
  helped: 'Helped (not the last visit)',
  pathsTitle: 'The paths buyers took',
  buyers: 'Buyers',
  share: 'Share',
  mergeRepeats: 'Merge repeat visits',
  watch: 'Watch these visits',
  lengthTitle: 'Visits before buying',
  timeTitle: 'Days from first visit to buying',
  sameDay: 'Same day',
  notVisits: 'Not counted as visits (only an error or a page that never loaded)',
  noVisitSeen: 'Bought with no visit we saw',
  // CVL-1016: a buyer whose visits were all set aside as likely bots (a robot-like browser) is said apart.
  setAsideBot: 'Bought, and every visit before it was set aside as a likely bot',
  crossDevice: 'Paths can\'t follow one person across devices unless your site tells us who they are.',
  empty: 'No buyers came back more than once in this window.',
  cut: 'Longer than 20 visits: the last 20 are shown.',
} as const;

/**
 * CVL-572: what a `purchase` event is called, by the site's stored type. On a SaaS site it is the sign-up Home already
 * counts as one (RESULTS.saas, funnel-main.ts RESULT_KEYS; our own are signup-conversion.ts), so no screen says anyone
 * bought. Every other type keeps a sale's words. The attribution card's goal can be a form or a contact, so its SaaS
 * words stay "result" rather than "sign-up".
 * ponytail: by site type, not by event: the rollups count by key and never see `properties.conversion`. A SaaS site
 * that also sends real sales reads "Signed up" for those too, as its Home tile already does (2026-10-30: no such site).
 * Split the stored key at ingest when one appears.
 */
const PURCHASE_AS_SALE = {
  name: ACTIONS.purchase,
  did: 'bought',
  to: 'buy',
  step: 'Completed a purchase',
  phrase: 'completed a purchase',
  caption: 'a completed purchase',
  group: 'Buying',
  check: 'We can’t tell from here whether it was a real order; your store’s order list will say.',
  attribution: ATTRIBUTION,
  // CVL-572 place 6 (cvl_kpi): the count's name, whether Shopify drafts are said apart, and why there is no revenue.
  unit: { one: 'order', many: 'orders' },
  drafts: true,
  noAmount: 'We saw purchases without a valid amount + currency — use the builder instruction from onboarding.',
};
const PURCHASE_AS_SIGNUP = {
  name: 'Signed up',
  did: 'signed up',
  to: 'sign up',
  step: 'Signed up',
  phrase: 'signed up',
  caption: 'a completed sign-up',
  group: 'Sign-ups',
  check: null,
  attribution: {
    ...ATTRIBUTION,
    subtitle: 'Every place someone came from before a result, and how each result is shared between those visits.',
    firstOnly: 'First result only',
    tileCameBack: 'Came back before the result',
    tileVisits: 'Visits before the result',
    tileDays: 'Days before the result',
    pathsTitle: 'The paths people took',
    buyers: 'People',
    lengthTitle: 'Visits before the result',
    timeTitle: 'Days from first visit to the result',
    noVisitSeen: 'Result with no visit we saw',
    setAsideBot: 'Result, and every visit before it was set aside as a likely bot',
    empty: 'No one came back more than once in this window.',
  },
  unit: { one: 'sign-up', many: 'sign-ups' },
  drafts: false,
  noAmount: 'We saw sign-ups, which carry no amount, so there is no revenue to report.',
};
export const purchaseWords = (siteType: string | null | undefined) => (siteType === 'saas' ? PURCHASE_AS_SIGNUP : PURCHASE_AS_SALE);

/** CVL-572 place 4: cvl_kpi's sentence beside a conversion figure whose result step (`one`, RESULTS) never had an event. */
export const neverStampedLine = (one: string): string => {
  const a = /^[aeiou]/.test(one) ? 'an' : 'a';
  return `The step set up to count ${a} ${one} has never had an event land on it, so there is no ${one} rate to report — not a rate of zero. Check that the event that counts as ${a} ${one} fires on the site (cvl_install_verify, cvl_funnels_list).`;
};

/** CVL-521 item 1 (owner 2026-10-27): the tabs of Traffic › Sources' "Where visits come from" card. Not "Sources":
 *  that is Traffic's own tab. */
/** CVL-521 (review of #1687): what a page's leave rate is held to, on Traffic › Pages and Page detail
 *  (pagesModel.js normWords / pagesAnswer). `{pages}` is "service pages"; `{name}` the owner's own type. */
export const PAGE_NORM = {
  site: 'across the site',
  type: 'on {pages}',
  custom: 'on your “{name}” pages',
  parent: 'on all {pages}',
  others: 'your other {pages}',
  othersCustom: 'your other “{name}” pages',
  othersSite: 'your other pages',
  // CVL-395 (app-04): a Pages losing row for a page that loses as a FIRST page.
  firstPage: 'as first page',
} as const;

export const SOURCE_TABS = {
  channels: 'All sources',
  sources: 'Campaign links',
} as const;

/** CVL-388 S25 (grill Q27): the SEO Overview's words. */
export const SEO_OVERVIEW = {
  searchVisits: 'Visits from Google',
  shown: 'Shown on Google',
  fromSearch: 'from search',
  pagesUpDown: 'Pages going up · down',
  scDetails: 'See Search Console details',
  backToOverview: 'Overview',
  pagesUp: 'Top pages going up',
  pagesDown: 'Top pages going down',
  noMovers: 'No page moved much between the two periods.',
  byImpressions: 'Ranked by times shown: too few visits from Google to rank by visits.',
  connect: 'Connect Search Console to see which searches bring people to your site.',
  waiting: 'Search Console is connected; Google\'s first numbers have not arrived yet.',
  noProperty: 'Search Console is connected, but no property is chosen, so nothing is read from Google yet.',
  reconnect: 'Search Console needs reconnecting before Google\'s numbers show here again.',
  window: 'last 28 days vs the 28 before',
  // CVL-521 item 6 (owner Q4: "—" means no change only): Google's two tiles with no Search Console numbers, by the
  // connection's state (gsc-state.js).
  gscTile: {
    'not-connected': 'Needs Search Console',
    reconnect: 'Connected · needs reconnecting',
    'no-property': 'Connected · choose a property',
    waiting: 'Waiting for Google',
    failed: 'Couldn’t load the Search Console status',
  },
  // S25b: Your next 3 moves.
  movesTitle: 'Your next 3 moves',
  movesHow: 'Ranked by Google views × how often the page turns visits into results.',
  movesByViews: 'Ranked by Google views alone: too few results are recorded yet to rank by worth.',
  movesNone: 'No move stands out: no page is slipping, and no search is close enough to page 1 yet.',
  // CVL-482 live fix 6: the one next step under movesNone (the 10-25 walk found it a dead end).
  movesConnect: 'Connect Search Console to see moves',
  // CVL-482 Slice 3: with no Search Console nothing backs movesNone ("no page is slipping"); this short true line instead.
  movesFromGsc: 'Moves come from Search Console\'s data.',
  movesTopBrief: 'Open the top Content brief',
  movesBriefs: 'See Content briefs',
  // CVL-482 Q14: the heading over the quiet demand notes (no button).
  demandTitle: 'Fewer searches, same place',
  siteRate: '(the site\'s rate: this page has under 30 visits)',
  doSnippet: 'Improve its title and description',
  doPush: 'Make a content brief',
  doRecover: 'Refresh this page',
  doIndexed: 'See it in Site audit',
} as const;

/**
 * S25: the Overview's one sentence, for the room and the MCP alike. `o` is readOverview's answer (apps/web/seo-overview.mjs);
 * `r` the site's result words (RESULTS). Every number with its comparison or its denominator.
 */
export function seoOverviewAnswer(o: {
  searchConsole?: string;
  search: { clicks: number; prevClicks: number } | null;
  /** CVL-969: Search Console's newer days, not final yet (0597); null without any. */
  provisional?: { days: number; clicks: number; impressions: number } | null;
  fromSearch: { visits: number; results: number; tracked: boolean };
}, r: ResultWords): string {
  if (!o.search) return ({ waiting: SEO_OVERVIEW.waiting, 'no-property': SEO_OVERVIEW.noProperty, reconnect: SEO_OVERVIEW.reconnect } as Record<string, string>)[o.searchConsole ?? ''] ?? SEO_OVERVIEW.connect;
  const n = (x: number) => x.toLocaleString('en-US');
  const p = o.provisional;
  const fresh = p ? `; in the ${n(p.days)} newer ${p.days === 1 ? 'day' : 'days'}, Google has shown the site ${n(p.impressions)} ${p.impressions === 1 ? 'time' : 'times'} and sent ${n(p.clicks)} ${p.clicks === 1 ? 'visit' : 'visits'} so far, provisional until Google settles ${p.days === 1 ? 'it' : 'them'}` : '';
  const google = `Google sent ${n(o.search.clicks)} ${o.search.clicks === 1 ? 'visit' : 'visits'} in the last 28 days (${n(o.search.prevClicks)} the 28 days before)${fresh}`;
  if (!o.fromSearch.tracked) return `${google}. No ${r.many} are recorded yet, so we can't tell which pages from Google are worth most.`;
  const { visits, results } = o.fromSearch;
  // Google counts its own clicks; our tag sees visits from every search engine (Bing, DuckDuckGo…), so the two differ.
  return `${google}; ${n(results)} of ${n(visits)} ${visits === 1 ? 'visit' : 'visits'} from all search engines became ${results === 1 ? `an ${r.one}`.replace(/^an ([^aeiou])/i, 'a $1') : r.many}.`;
}

/** S25b: one move in words — what Google shows, then how the page converts (with its denominator). Shared by room and MCP. */
export type SeoMove = { kind: 'snippet' | 'push' | 'recover' | 'indexed'; page: string; query: string | null; position?: number; views: number; clicks?: number; lost?: number; rate: { results: number; visits: number; estimated: boolean };
  /** CVL-482 1.1: a recover move's page position before (with `position` now), and the searches that lost the most. */
  prevPosition?: number; lostSearches?: Array<{ query: string; views: number; before: number; lost: number }> };
export function seoMoveLine(m: SeoMove, r: ResultWords): { lever: string; facts: string; action: string } {
  const n = (x: number) => x.toLocaleString('en-US');
  let path = m.page;
  try { path = new URL(m.page).pathname || '/'; } catch { /* already a path */ }
  const times = (x: number) => `${n(x)} ${x === 1 ? 'time' : 'times'}`;
  const lever = {
    snippet: `“${m.query}”: Google shows ${path} at ${m.position} and showed it ${times(m.views)}; ${n(m.clicks ?? 0)} clicked.`,
    push: `“${m.query}”: ${path} is at ${m.position}, on page 2; Google showed it ${times(m.views)}.`,
    recover: `${path}: Google showed it ${times(m.views)}, ${n(m.lost ?? 0)} fewer than the 28 days before${m.prevPosition != null && m.position != null ? `; its place fell from ${m.prevPosition} to ${m.position}` : ''}.${lostLine(m.lostSearches)}`,
    indexed: `${path} brings ${r.many} but Google has not indexed it.`,
  }[m.kind];
  const facts = `${n(m.rate.results)} of ${n(m.rate.visits)} visits ${m.rate.estimated ? 'to the site' : 'to this page'} became ${r.many}${m.rate.estimated ? ` ${SEO_OVERVIEW.siteRate}` : ''}.`;
  const action = { snippet: SEO_OVERVIEW.doSnippet, push: SEO_OVERVIEW.doPush, recover: SEO_OVERVIEW.doRecover, indexed: SEO_OVERVIEW.doIndexed }[m.kind];
  return { lever, facts, action };
}

/** CVL-482 1.1: " Lost most on “a” (250 fewer), “b” (50)." — the searches behind a page's lost views; '' with none. */
function lostLine(list?: Array<{ query: string; lost: number }>): string {
  if (!list?.length) return '';
  return ` Lost most on ${list.map((s, i) => `“${s.query}” (${s.lost.toLocaleString('en-US')}${i === 0 ? ' fewer' : ''})`).join(', ')}.`;
}

/**
 * CVL-482 Q14 (owner 2026-10-24): the quiet note for a page Google showed less while its place held — fewer people
 * searched. No button: nothing on the page needs doing. `sameAsLastYear` names the month when last year dipped too.
 */
export function seoDemandNote(d: { page: string; query: string | null; position: number; sameAsLastYear: string | null }): string {
  let path = d.page;
  try { path = new URL(d.page).pathname || '/'; } catch { /* already a path */ }
  const head = d.query
    ? `Google showed ${path} for “${d.query}” less often in the last 28 days, at about the same place (${d.position}).`
    : `Google showed ${path} less often in the last 28 days, at about the same place (${d.position}).`;
  return d.sameAsLastYear ? `${head} The same happened last ${d.sameAsLastYear}.` : head;
}

/** CVL-388 S26 (grill Q26): Content briefs, one item per page. */
export const SEO_BRIEFS = {
  searchToWin: 'The search to win',
  newPage: 'A new page',
  rankedBy: 'Ranked by Google views × how often the page turns visits into results.',
  rankedByViews: 'Ranked by Google views (or search volume for a new page): too few results are recorded yet to rank by worth.',
  notStarted: 'Not started',
  writing: 'Writing',
  ready: 'Ready',
  failed: 'Didn\'t finish',
  thin: 'Not enough to go on',
  // CVL-544: a written brief with [Fill in: …] gaps only the owner can fill (briefState needs_facts); it still opens.
  needsFacts: 'Facts needed',
  write: 'Write the brief',
  open: 'Open',
  tryAgain: 'Try again',
  seeAll: 'See all searches',
  hideAll: 'Back to the pages',
  // CVL-480 D32: Drafts lists what went live under it; Content briefs' final section (owner decision 2026-10-25: pages
  // whose 28-day result is in, and pages D32 closed with no published draft), each row with its date.
  completed: 'Completed',
  none: 'No page needs a brief right now: the searches your pages could win are already won, or not found yet.',
  wonElsewhere: 'won by a different kind of page (a guide, a map, a shop) — left out',
  whyThisPage: 'Why this page',
  noSearchConsole: 'Search Console is not connected, so how often Google shows this page is not known.',
  searchesThisPage: 'Searches to win',
  // CVL-388 R-S24-D01: Google leaves private searches out of its search list but counts them in a page's
  // [removed when published: a note that named a real site or a private business detail]
  privateSearches: 'Google keeps some searches private, so these add up to less than this page’s Google numbers.',
  keep: 'Keep',
  keepNote: 'Already in the top 3: keep its words in the title and main heading.',
  topPagesDo: 'Benchmark (estimated)',
  wordsEstimate: 'an estimate: the count includes menus and footers',
  titleOptions: 'Title options',
  metaOptions: 'Description options',
  moreToDo: 'more in the full list',
  copyBrief: 'Copy brief',
  copied: 'Brief copied: paste it into a document or send it to your writer.',
  copyFailed: 'This browser did not allow the copy.',
  makeBrief: 'Make brief',
  // CVL-482 1.1 (owner Q2): "Refresh this page" — a brief locked to the page that lost views.
  refresh: 'Refresh',
  refreshNone: 'No refresh brief for this page yet',
  refreshNoneText: 'It studies the pages that rank for the search this page lost most, and keeps to this page.',
  lostTitle: 'What this page lost',
  lostNoSearches: 'Search Console has not given the searches behind it, so only the page’s own total is shown.',
  nOpen: 'open',
  stageGoogle: 'Reading Google',
  stagePages: 'Reading top pages',
  stageWriting: 'Writing',
  stageFacts: 'Checking facts',
  wonElsewhereRow: 'Won elsewhere',
  briefHeading: 'SEO content brief',
  whatToKeep: 'What to keep',
  keepNone: 'Nothing ranks in Google\'s top 3 yet, so nothing has to be kept.',
  metaTitle: 'Meta title',
  metaDescription: 'Meta description',
  outline: 'Outline',
  doCheck: 'Do + Check',
  // CVL-388: crawl ticking (S27) is not built, so the note must not promise it (#1301's words).
  doCheckNote: 'Work through these yourself: Convertlyft does not tick them off for you yet.',
  writerNote: 'Writer note',
  nothingToFill: 'Nothing left for you to fill in: every line came from your own pages.',
  machineReady: 'Machine-ready checklist',
  // CVL-482 3.4 (owner Q10, Q13): ONE Content briefs list with stages (seo-brief-stages.mjs).
  stageToReview: 'To review',
  stageWritingNow: 'Writing',
  stageReadyToPublish: 'Ready to publish',
  stageLive: 'Live',
  stageWorked: 'Worked',
  stageGotWorse: 'Got worse',
  stageNoClearChange: 'No clear change',
  writingStep: 'Writing · step {n} of 3',
  factsNeeded: '{n} facts needed',
  factNeeded: '1 fact needed',
  yourTurn: 'Your turn',
  yourTurnOf: 'Your turn · {n} of {max}',
  moreIdeas: '{n} more ideas · free until you pick one',
  moreIdea: '1 more idea · free until you pick one',
  sectionWaiting: 'Waiting on Google · nothing to do',
  // CVL-482 3.4 review 2: a published page past the rows judged in one read; never "nothing to do".
  sectionNotChecked: 'Published · not checked yet',
  // Review d (2026-10-25): live pages Google's numbers cannot judge — the row says why (never "nothing to do").
  sectionNotMeasured: 'Live · not measured',
  // Review f: a Completed row says which day — its 28-day result came in, or it closed (CVL-480 D32, no published draft).
  resultOn: 'Result {date}',
  closedOn: 'Closed {date}',
  noBeforeRow: 'No Search Console numbers from before it went live, so it can’t be compared.',
  measuringLeft: 'Measuring · {n} days left',
  later: 'Later',
  laterTomorrow: 'Later: tomorrow, {date}',
  laterWeek: 'Later: next week, {date}',
  laterMonth: 'Later: in a month, {date}',
  laterUntil: 'back on {date}',
  notForUs: 'Not for us',
  showAgain: 'Show again',
  olderCount: 'Older ({n})',
  notForUsCount: 'Not for us ({n})',
  laterCount: 'Later ({n})',
  olderLine: 'Unopened for 30 days. Nothing is deleted: open one to bring it back.',
  olderSearch: 'Search older briefs',
  notForUsLine: 'Never suggested again. Show one again to bring it back.',
  laterLine: 'Each comes back on its day, or sooner when its page is crawled again or its ranking moves.',
  setForLater: 'Set for later',
  markedNotForUs: 'Marked not for us',
  shownAgain: 'Shown again',
  allowanceLine: '{n} of {m} used · {auto} automatic, {yours} yours',
  briefTab: 'Brief',
  draftTab: 'Draft',
  openDraft: 'Open draft',
  // CVL-482 3.6 (owner Q8): the brief's and the draft's presses, each one kind. Toasts: at most 3 words.
  searchAdded: 'Search added',
  searchSkipped: 'Search skipped',
  searchesAdded: 'Searches added',
  briefIdeaAdded: 'Brief idea added',
  sending: 'Sending…',
  sent: 'Sent',
  copyNext: 'Select the text and copy it with your keyboard instead.',
  rebuildFree: 'Free: this brief was already counted this month.',
  markedReady: 'Marked ready',
  deleting: 'Deleting…',
  draftDeleted: 'Draft deleted',
  draftsEmpty: 'Drafts appear when you send a brief to Drafts or press Write the fix on an issue in Site audit.',
  openBriefs: 'Open Content briefs',
  openInBrief: 'Open in its brief',
} as const;

/** S26: the Content briefs answer: how many pages could earn more, and where to start. */
export function seoBriefsAnswer(o: { items: Array<{ page: string | null; keyword: string }>; more: number }): string {
  if (!o.items.length) return SEO_BRIEFS.none;
  const n = o.items.length + o.more;
  const first = o.items[0]!;
  let where = `a new page for “${first.keyword}”`;
  if (first.page) { try { where = new URL(first.page).pathname || '/'; } catch { where = first.page; } }
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'page' : 'pages'} could earn more from Google. Start with ${where}.`;
}

/** The owner-facing word lists, for the guard's "every term is in the glossary" check. */
/** Owner 2026-10-20: "Record every visit", on by default (capture-store.ts); turned down, only visits that matter. */
export const CAPTURE = {
  label: 'Record every visit',
  everyVisit: 'Visits are recorded, short ones too',
  problemsOnly: 'Only visits that matter are recorded',
  help: 'On: visits are recorded, short ones too. Off: a visit is recorded only when it matters — an error, a rage or dead click, a form left, or a key page such as checkout or contact — and then from its start.',
} as const;

/**
 * CVL-446 #7 (owner decision 2026-10-22): today's limit for paid search data, said ROUNDED, in fixed steps, the
 * same words in the app, email and MCP (daily-limit.ts limitStep). Never a figure, a credit or a dollar.
 */
export const DAILY_LIMIT = {
  under_1: 'Under 1% of today’s limit for paid search data used.',
  about_5: 'About 5% of today’s limit for paid search data used.',
  about_10: 'About 10% of today’s limit for paid search data used.',
  about_25: 'About 25% of today’s limit for paid search data used.',
  about_50: 'About 50% of today’s limit for paid search data used.',
  about_75: 'About 75% of today’s limit for paid search data used.',
  nearly_all: 'Nearly all of today’s limit for paid search data is used.',
  used_up: 'Today’s limit for paid search data is used up.',
  // Owner decision (a): the daily limit grows with the plan step.
  comesBack: 'New search data comes back at midnight, site time, or move up a plan step for a higher daily limit.',
  storedStill: 'Everything already stored still reads normally.',
  nearLine: 'Big lookups may wait until tomorrow; stored results still read normally.',
  atLimitTitle: 'New search data comes back tomorrow',
  // The one refusal sentence for the room and its doors (replaces "Search data refreshes tomorrow.").
  capReason: 'New search data comes back tomorrow, or move up a plan step for a higher daily limit.',
  pill: 'Search data comes back tomorrow',
} as const;

/**
 * CVL-482 1.11 (owner Q8, Q17, 2026-10-24): THE SEO ROOM'S ONE ACTION STANDARD (room/action.jsx). Instant: the change
 * shows at once, a toast of at most 3 words (noun + verb) with Undo for 10 s; a refusal puts it back and a banner says
 * the real reason and one next step. Short: pressed, "Saving…", a tick. Long: a card with named steps, the site's own
 * usual time, leave and come back to a dot. Spend: what it uses, on the button, before the press.
 */
export const SEO_ACTION = {
  saving: 'Saving…',
  saved: 'Saved',
  copying: 'Copying…',
  copied: 'Copied',
  marking: 'Marking…',
  marked: 'Marked published',
  starting: 'Starting…',
  usesOne: 'uses 1 of {limit}',
  noneLeft: '0 of {limit} left · resets {date}',
  leftAfter: '{left} of {limit} left this month',
  usually: 'Usually about {n} min.',
  leave: 'You can leave this page: a dot on SEO in the menu shows when it is ready.',
  change: 'Change',
  changeWhere: 'Country and device: {where}',
  more: 'More actions',
  notSaved: 'Not saved: {what}',
  briefReady: 'Brief ready for “{search}”',
  briefReadyDot: 'A brief is ready',
  // CVL-482 3.6: a crawl started by Run crawl now is watched the same way.
  crawlReadyDot: 'A crawl is done',
  crawlFinished: 'Crawl finished',
  crawlStopped: 'Crawl stopped',
  open: 'Open',
  makingBrief: 'Making your brief',
  // Toasts: at most 3 words, noun + verb (Polaris toast rule; ux-research.md §4).
  competitorPinned: 'Competitor pinned',
  pinRemoved: 'Pin removed',
  competitorHidden: 'Competitor hidden',
  competitorBack: 'Competitor restored',
  searchTracked: 'Search tracked',
  searchesTracked: 'Searches tracked',
  trackingStopped: 'Tracking stopped',
  hiddenUntil: 'Hidden until {date}.', // CVL-621 (owner pick A): the date only, no keyword comeback
  // A refusal's one next step when its reason cannot name one (no answer, signed out, a seat's right).
  nextOffline: 'Check your connection, then press again.',
  nextSignIn: 'Sign in again, then press again.',
  nextRights: 'Ask the account owner to give your seat this right.',
  // Check now's waiting card (positions land as the vendor answers).
  checkingTitle: 'Checking {n} searches in the top 10',
  checkSent: 'Check sent',
  checkLanding: 'Positions coming in: {done} of {n}',
  checkDone: 'All positions in',
  // A Check now answered without starting and without a reason of its own.
  checkNotStarted: 'The check did not start.',
  // CVL-482 3.2 (owner Q3): Rankings shows 5 competitor columns; the rest are listed under them and swap in.
  alsoTracked: 'Also tracked',
  swapIn: 'Swap into a column',
  swapFor: 'Show {site} instead of {column}',
  columnSwapped: 'Column swapped',
  bestPosition: 'Best position for this search',
  // CVL-482 3.3 (owner Q3, Q4): Competitors is the tracked list; the rest one press away; dismissed sites under Hidden.
  trackedHere: 'Tracked on this site',
  suggestions: 'Suggestions',
  showAll: 'Show all ({n} more)',
  showFewer: 'Show fewer',
  hiddenCount: 'Hidden ({n})',
  showAgain: 'Show again',
  noneTracked: 'No competitor is tracked on this site yet: pin one below, or the next scoring run picks the closest ones.',
  // CVL-482 3.5: a phone card shows four figures; the rest of the row's columns open under it.
  cardMore: 'More ({n})',
  cardLess: 'Less',
  // CVL-482 3.6 (owner Q8): the Keywords, keyword page and Rankings presses (toasts at most 3 words).
  addedToBriefs: 'Added to briefs',
  briefIdeaRemoved: 'Brief idea removed',
  markedMoney: 'Marked money',
  markedNotMoney: 'Marked not money',
  added: 'Added',
  stepsRunning: 'The SEO steps are already running for this site, so nothing new was started. Press again once they finish.',
  keywordsTitle: 'Reading your keywords again',
  keywordsSent: 'Step started',
  keywordsReading: 'Reading search data for each keyword',
  keywordsDone: 'Keywords updated',
} as const;

/** CVL-482 2.2 (rework of #1297): the whole draft can be edited; the claim check runs again on Save. */
export const SEO_DRAFT_EDIT = {
  edit: 'Edit body and FAQ',
  doneEditing: 'Show with fill-ins marked',
  sectionHeading: 'Section {n} heading',
  sectionText: 'Section {n} text',
  question: 'Question {n}',
  answer: 'Answer {n}',
  // Toasts: at most 3 words, noun + verb.
  saved: 'Draft saved',
  undone: 'Changes undone',
  nothingChanged: 'Nothing to save',
  youChanged: 'You changed the {fields}. Sending the brief to Drafts again keeps them.',
  checkTitle: 'Claim check on your words',
  checkLines: '{n} {lines} your own pages never back up. Check {them} before you publish; your words stay as you wrote them.',
  checkClear: 'Nothing you saved states a price, figure, time, guarantee or name your own pages don’t.',
  checkedAt: 'Checked when you saved, {when}.',
  checking: 'Checking your words against your own pages…',
  checkFailed: 'The check could not run just now. Save again to try once more.',
} as const;

/**
 * CVL-482 2.1 (rework of #1268; owner Q5, Q6, Q12): a content brief after its page is published — I've published,
 * Confirmed live (the crawl read the page with the draft's title and H1), the checklist ticks, Worked, and Track.
 */
export const SEO_PUBLISHED = {
  afterPublish: 'After you publish',
  notYet: 'Once the page is live, say where, and the next crawl reads it back and ticks what it sees.',
  iPublished: "I've published",
  where: 'The address where the page went live',
  whereHelp: 'On your own site. The next crawl reads it back.',
  cancel: 'Cancel',
  // Toasts: at most 3 words, noun + verb.
  markedPublished: 'Page marked published',
  published: 'Published',
  confirmedLive: 'Confirmed live',
  publishedAt: '{path} · said {date}',
  confirmedOn: '{path} · confirmed {date}',
  waitingCrawl: 'Waiting for the next crawl to read the page with your title and H1.',
  elsewhere: 'Published at a different address?',
  crawlSaw: 'What the crawl saw',
  notSeenYet: 'not seen yet',
  worked: 'Worked',
  gotWorse: 'Got worse',
  noClearChange: 'No clear change yet',
  waitingFor: 'waiting for {what}',
  measuring: 'Measuring, {n} {days} left',
  noSearchConsole: 'Connect Search Console to see whether it worked.',
  noBefore: 'Waiting for Search Console’s 28 days before it went live; without them there is nothing to compare with.',
  views: 'Views',
  position: 'Average position',
  clicks: 'Clicks',
  tooFew: 'too few to judge',
  aboutSame: 'about the same',
  waitViews: 'more views (100 in 28 days)',
  waitPositionViews: 'more views to judge position (20 in each 28 days)',
  waitClicks: 'more clicks (10 in each 28 days)',
  workedNote: 'Before and after, not a test: the 28 days after it went live against the 28 before. Other changes and the season move these too.',
  trackAsk: 'Track “{search}” so we can see its position move?',
  trackUsed: '({used} of {limit} used)',
  trackCount: '({used} tracked)',
  track: 'Track',
  notNow: 'Not now',
  swapAsk: 'All {limit} of your tracked searches are used. Stop tracking one of these to track “{search}”:',
  swap: 'Swap',
  searchesSwapped: 'Searches swapped',
  whyNotSeenFor: 'not in the top {depth} for {n} {weeks}',
  whyNeverSeen: 'not seen in the top {depth} yet',
  whyNotChecked: 'not checked yet',
  whySeenOn: 'last in the top 100 on {date}',
  footerConfirmed: 'Confirmed live {n} of {m}',
  footerWorked: 'Worked: {n} of {k}',
  footerWorkedNewest: 'Worked: {n} of the newest {k}',
  footerTooEarly: '{n} too early',
  footerNoneYet: 'Worked: too early',
} as const;

/** The editor's field names as the owner reads them (what a re-send keeps). */
export const DRAFT_FIELD_WORDS = { title: 'title', meta: 'meta description', h1: 'H1', outline: 'outline', body: 'body', faq: 'FAQ' } as const;

/** CVL-482 3.6 (owner Q8): the words the SEO button audit added to Settings, setup and the market note. */
export const SEO_SETUP = {
  scheduleNone: 'No crawl is scheduled yet. Pick how often and how many pages, then Save.',
  scheduleNow: 'Scheduled: {schedule}, up to {pages} pages each time.',
  scheduleOff: 'Crawl schedule: off. Crawls run only when you press Run crawl now.',
  scheduleNoPages: 'No pages are left this month, so the scheduled crawl waits until they refill on the 1st.', // CVL-872 (owner Q-872cap 2)
  buyBeforeRefill: 'To crawl before the 1st, buy more pages and start the crawl yourself.', // CVL-872 (owner Q-872up1): then Buy more pages
  deviceOnMarket: 'Phone or computer is set on each market above: Add market picks it for a new one.',
  needsReconnect: 'Needs reconnecting: Google stopped accepting the connection.',
  reconnect: 'Reconnect',
  changeMarket: 'Change it in Settings › Site & market',
  crawlStarted: 'Crawl started',
  crawlNotStarted: 'The crawl did not start.',
  crawlRanAt: 'Crawl ran {when}. Start another?',
  crawlStartedAt: 'Crawl started {when}. Start another?',
  crawlStartAnother: 'Start another crawl now',
  pinsNext: 'Untick some and press Finish setup again.',
  whiteLabelLine: 'Your agency’s name, logo and colours on this site’s printable report (PDF), and none of ours.',
  whiteLabelSaved: 'Saved. The printable report carries it now.',
  copyBlocked: 'This browser did not allow copying.',
  copyBlockedNext: 'Select the address and copy it yourself.',
  chainRetryUses: 'Running it again can make content briefs, which use this month’s SEO content briefs.',
} as const;

/**
 * CVL-482 3.6 (owner Q8): SEO › Research's presses on the one action standard. Research is included in the plan, so
 * no price is said: what a press uses is today's limit for paid search data, in the server's own rounded words.
 */
export const SEO_RESEARCH = {
  uses: 'Uses today’s limit for paid search data.',
  asking: 'Asking the data source',
  storing: 'Storing what comes back',
  waitSearch: 'Searching “{q}”',
  waitFetch: 'Fetching {tab} for “{q}”',
  waitLookup: 'Looking up {domain}',
  waitBacklinks: 'Checking who links to your site',
  waitList: 'Reading this list',
  waitHistory: 'Reading the history list',
  waitGap: 'Checking the link gap',
  waitAi: 'Checking AI answers',
  waitAsk: 'Asking the assistants',
  trackIn: 'Track in {market}',
  addToBriefs: 'Add to Content briefs',
  alreadyTracked: 'Already tracked',
  addedToBriefs: 'Added to briefs',
  exportList: 'Export',
  pastLookups: 'Past lookups',
  seedMissing: 'this phrase itself was not in the results',
  questionsNote: 'Questions are the question-shaped searches among the phrase matches: the fetch reads the phrase matches and shows only the questions in them.',
  getHistory: 'Get the history list',
  historyNote: 'New and lost sites each month come from the history list.',
  gapRefreshHint: 'Press Refresh link gap to compare the rivals you use now.',
  storedNext: 'Your stored results below still read normally.',
} as const;

/**
 * CVL-500 B: the site audit's line where a new owner looks first (Home, What to do, setup, the SEO Overview), from the
 * crawl's own state and counts (GET /seo/room `audit`), and the SEO set-up reachable again once its work is done.
 */
export const SEO_FIRST_AUDIT = {
  running: 'Site audit is reading your site now (started {time}). What it finds shows in Site audit.',
  first: 'First site audit: {issues}, {youFix} for you to fix.',
  latest: 'Latest site audit: {issues}, {youFix} for you to fix.',
  firstClean: 'First site audit: no issues on the {pages} it read.',
  latestClean: 'Latest site audit: no issues on the {pages} it read.',
  firstMaybe: 'First site audit: {issues}, {youFix} for you to fix (some may be expected).',
  latestMaybe: 'Latest site audit: {issues}, {youFix} for you to fix (some may be expected).',
  failed: 'The crawl of your site stopped before it finished. Site audit says why and can run it again.',
  open: 'Site audit',
  todoWhen: 'Site audit’s issues join this list at the weekly check, Mondays at 07:00 UTC.',
  setUpAgain: 'Set up SEO again',
  setUpAgainLine: 'Go through the SEO set-up again: market, Search Console, crawl, keywords and competitors.',
} as const;

/**
 * CVL-916 (owner, 13 Nov 2026 on the "AI at work" mockup: "this is exactly it"; 15 Nov: "what we have is a good
 * template", "go ahead with Trial Cut"): the room where an owner watches a job worked through on their site, a line
 * per step with the step's own count. A running step reads in `now`'s words (SEO_FIRST_RUN's, without its "first").
 * No raw step or tool name is ever shown.
 */
export const DESK = {
  who: 'Convertlyft',
  off: 'AI at work is not switched on for this site.',
  needs: 'this room needs',
  tally: {
    working: 'working',
    found: 'found',
    needYou: 'need you',
    needsYou: 'needs you',
  },
  answerWorking: 'Convertlyft is working on your site now.',
  answerIdle: 'Nothing has been worked through here yet. Pick a job in the box.',
  here: 'Convertlyft is here',
  wasHere: 'Convertlyft was here',
  panes: {
    audit: 'Site audit',
    google: 'Pages on Google',
    funnel: 'Main funnel',
    visits: 'Visits that stopped',
    traffic: 'Where visits came from',
    // Persona round 2 (17 Nov): the Overview's plan, the top of What to do.
    plan: 'This week',
  },
  plan: {
    all: 'See all {n} in What to do',
    empty: 'Nothing on your list this week. Ask “What should I fix first?” and the changes it suggests land here.',
    failed: 'Your to-do list could not be read.',
    retry: 'Try again',
    // ux3 (17 Nov): a row carries its change; a mark says how it went.
    do: 'Do: {do}',
    marked: '“{title}”: {mark}.',
    notSaved: 'That did not save. Nothing changed; try again.',
  },
  // ui2-2 / ux2-2 (17 Nov): where Convertlyft works, or what it put on, when that is scrolled out of view.
  edge: { ai: 'Convertlyft is on {title}', newOne: '1 new pane', newMany: '{n} new panes', up: 'Scroll up', down: 'Scroll down' },
  pane: {
    add: 'Add a pane',
    fill: 'Fill the desk',
    unfill: 'Back to its place',
    off: 'Take off the desk',
    // pu-8 (17 Nov): taking a pane off can be undone.
    offDone: '“{title}” taken off.',
    move: 'Move this pane. Arrow keys swap it with the next one.',
    swapped: 'The two panes swapped places.',
    size: 'Resize this pane. Arrow keys make it wider, narrower, taller or shorter.',
    sized: 'The pane changed size.',
    open: 'Open {title}',
    // Owner, 17 Nov: each pane has its own ask box.
    ask: 'Ask about {title}',
    // Owner, 17 Nov: a pane Convertlyft put on a worksheet itself carries this until the owner uses it.
    added: 'Added by Convertlyft',
  },
  // CVL-942 (owner, 16 Nov: "include new worksheet"): worksheets, tabs of desks.
  sheet: {
    overview: 'Overview',
    add: 'New worksheet',
    numbered: 'Worksheet {n}',
    list: 'Worksheets',
    rename: 'Rename',
    close: 'Close worksheet',
    // Owner, 17 Nov: the open tab's ▾, a menu like Google Sheets' (Rename, Close worksheet).
    options: 'Worksheet options',
    closed: '“{name}” closed.',
    undo: 'Undo',
    empty: 'Nothing on this worksheet yet. Add a pane, or ask Convertlyft.',
  },
  // Owner, 17 Nov ("stuff jumping around"): a read of the AI's, in the owner's words.
  read: {
    now: 'Reading {what}',
    done: 'Read {what}.',
    failed: 'Could not read {what}.',
    what: {
      todos: 'your to-do list',
      errors: 'the errors on your site',
      visitors: 'your visitor numbers',
      stuck: 'where people get stuck',
      recordings: 'visit recordings',
      funnel: 'your funnels',
      briefs: 'your SEO content briefs',
      drafts: 'your drafts',
      competitors: 'who competes with you on Google',
      rankings: 'your Google rankings',
      keywords: 'your searches',
      audit: 'the site audit',
      search: 'your Google search numbers',
      health: 'your site health',
      other: 'your site’s data',
    },
  },
  // Owner, 17 Nov (autonomy, "Do it all"): a change Convertlyft made itself, and its Undo.
  act: {
    undo: 'Undo',
    undone: 'Undone.',
    undoFailed: 'This could not be undone.',
  },
  // CVL-942 (owner, 16 Nov: "collapse the part showing the AI part"): the AI panel folds to a thin rail.
  rail: {
    collapse: 'Collapse the AI panel',
    open: 'Open the AI panel',
    // a11y-8 (17 Nov): the edge between the panes and the AI panel had no name.
    resize: 'Resize the AI panel',
  },
  audit: {
    none: 'Your site has not been read yet.',
    last: 'The last site audit read {n}.',
  },
  did: {
    heading: 'What they did',
    empty: 'Nothing yet. Start a job in the box and each step shows here as it finishes.',
    // Owner, 17 Nov: said when Convertlyft puts a pane on a worksheet itself.
    put: 'Put {title} on “{sheet}”.',
    asked: 'Asked about {title}: “{question}”',
    // Owner, 17 Nov: real visits, replayed in the Recordings pane.
    watch: 'Watching a visit: {why}',
    // ui2-6 / pu2-5 (17 Nov): a line said again and again shows once, with its count.
    times: '×{n}',
    timesSr: 'said {n} times',
    fixRead: 'Read the main funnel: {steps}, {visits}.',
    fixStopped: 'After “{step}”, {lost} of {reached} visits did not go on.',
    fixNone: 'No step loses enough visits to single one out yet.',
    fixVisits: 'Read {n} that stopped there.',
    fixDead: 'On {path}, “{text}” was clicked {n} times and nothing happened.',
    traffic: 'Read where {n} visits came from.',
    google: 'Read Google’s numbers for the last 28 days.',
    googleDown: '{path}: {before} → {now} {unit} from Google.',
    googleNone: 'No page fell in these 28 days.',
  },
  now: {
    crawl: 'Site audit is reading your site now.',
    crawlPages: 'Site audit is reading your site now: {n} so far.',
    enrich: 'Finding the searches your pages can win.',
    competitors: 'Finding who competes with you for those searches.',
    opportunities: 'Choosing what to work on first.',
    briefs: 'Writing content briefs.',
  },
  lines: {
    crawl: 'Site audit read your site: {n}.',
    enrich: 'In total: {n} your pages can win.',
    competitors: 'In total: {n} competing with you for those searches.',
    opportunities: 'In total: {n} to work on, in order.',
    briefs: 'In total: {n} ready.',
    searchConsole: 'In total: {n} from your Search Console.',
  },
  units: {
    page: 'page',
    pages: 'pages',
    search: 'search',
    searches: 'searches',
    site: 'site',
    sites: 'sites',
    todo: 'to-do',
    todos: 'to-dos',
    brief: 'content brief',
    briefs: 'content briefs',
    visits: 'visits',
    timesShown: 'times shown',
    thing: 'thing',
    things: 'things',
    step: 'step',
    steps: 'steps',
    visit: 'visit',
    recorded: 'recorded visit',
    recordeds: 'recorded visits',
  },
  steps: {
    crawl: 'site audit',
    enrich: 'keywords',
    competitors: 'competitors',
    opportunities: 'to-dos',
    briefs: 'content briefs',
  },
  stopped: 'The {step} step stopped: {reason}',
  waitingLimit: 'The {step} step is waiting for the daily limit for paid search data.',
  waitingYou: 'The {step} step is waiting for you. Open SEO to answer.',
  noReason: 'no reason was given',
  box: {
    label: 'Pick a job',
    traffic: 'Get more traffic',
    trafficAbout: 'Reads your site, finds the searches your pages can win and chooses what to work on first. It uses your plan’s site audit and search data.',
    placeholder: 'Or type the job',
    send: 'Start',
    noMatch: 'This box runs one job for now: “Get more traffic”. For anything else, ask your own AI app.',
    running: 'Already running. Each step shows as it finishes.',
    started: 'Started. Each step shows as it finishes.',
    // Owner, 17 Nov: a refused audit was silent on the desk (its banner lives on the SEO page).
    notStarted: 'The site audit did not start: {reason}',
  },
  found: {
    heading: 'Found',
    empty: 'Nothing found yet.',
    add: 'Add to What to do',
    adding: 'Adding…',
    added: 'On What to do',
    notAdded: 'It was not added. Try again.',
    search: '“{keyword}”: {reason}.',
    todoImprove: 'Improve {page} for “{keyword}”',
    todoCreate: 'Write a page for “{keyword}”',
  },
  ais: 'Your AIs',
  worker: {
    src: 'Convertlyft’s own',
    idle: 'Ready. Pick a question below.',
    done: 'Done. Found {n}.',
    doneNone: 'Done. Nothing to single out.',
    answered: 'Done. Answered you.',
  },
  app: {
    src: 'your AI app',
    used: 'Connected. Last used {when}.',
    unused: 'Connected. Not used yet.',
    // Owner, 17 Nov: the connected AI apps fold away under one line; Convertlyft's own line stays.
    count: '{n} AI apps',
    countOne: '{n} AI app',
  },
  filter: {
    all: 'Everything',
    found: 'Found',
    none: 'Nothing found yet. It will be listed here.',
  },
  showMe: 'Show me',
  cur: {
    reading: 'Reading',
    checking: 'Checking',
    marked: 'Marked it',
    found: 'Found it',
    done: 'Done',
  },
  sub: {
    funnels: 'Funnels',
    seo: 'SEO',
    recordings: 'Recordings',
    traffic: 'Traffic',
    last28: 'last 28 days',
    stoppedHere: '{n} that stopped here',
  },
  funnel: {
    step: 'Step',
    visits: 'Visits',
    lost: 'Did not go on',
    most: 'Most lost',
    note: '{from} – {to}. {end} of {start} visits reached the last step.',
    none: 'This site has no main funnel to read yet.',
  },
  google: {
    visits: 'visits from Google',
    before: '{before} the 28 days before · shown {shown} times',
    updown: 'Pages going up and down',
    snippet: 'Shown a lot, clicked little',
    snippetRow: 'at {position} · shown {views}',
    clicks: '{n} clicks',
    note: 'Against the 28 days before.',
  },
  visits: {
    before: 'Ask “What should I fix first?” and the visits that stop where most do are listed here.',
    none: 'No recorded visit stopped there in these days.',
  },
  traffic: {
    note: '{from} – {to}. {n} visits in all.',
  },
  jobs: {
    fix: 'What should I fix first?',
    traffic: 'Where do my visits come from?',
  },
  ask: {
    placeholder: 'Pick a question, or type it…',
    send: 'Send',
    foot: 'Convertlyft answers from your site’s own numbers. No AI writes these.',
    // sam-4 (17 Nov): when an AI answers, the footer says so.
    footAi: 'Written by Convertlyft’s AI from your site’s own numbers. Every number is checked against what it read.',
    noMatch: 'I can answer three things here: what to fix first, where your visits come from, and how to get more traffic. For anything else, ask your own AI app.',
    busy: 'One thing at a time: this starts when the job on the desk is done.',
    // Persona round 2, 17 Nov: a question asked while one runs waits its turn, and says so.
    queued: 'Next: “{question}”. It starts when this answer is done.',
    // pu-6 (17 Nov): an answer can be stopped.
    stop: 'Stop',
    stopped: 'Stopped.',
    // pu2-2 / ui2-5 (17 Nov): a reload mid-answer says what it cut short; waiting questions are never re-sent on their own.
    reloaded: 'Stopped when you left this page: “{question}”.',
    notAsked: 'Not asked, you left this page first: “{question}”.',
    again: 'Ask again',
  },
  st: {
    fixRead: 'Reading the main funnel',
    fixCheck: 'Checking who stopped after “{step}”',
    fixVisits: 'Reading the visits that stopped there',
    traffic: 'Reading where visits came from',
    google: 'Reading pages on Google',
  },
  card: {
    fix: '{lost} of {reached} visits ({share}) stop after “{step}”.',
    fixVisits: '{n} of them are recorded: watch what they did.',
    fixTodo: 'Find why visits stop after “{step}” ({share} do)',
    fixShort: 'stuck after “{step}”',
    googleTodo: 'Look at {path}: it gets less from Google',
    googleShort: 'less from Google',
  },
  top: {
    found: 'Found so far: {text}',
    fix: '{share} of visits stop after “{step}”.',
    google: '{path} gets less from Google.',
    many: '{n} found.',
  },
  reply: {
    traffic: '{name} sent the most visits: {n} of {total} ({share}).',
    trafficNext: 'Then {name} with {n} ({share}).',
    trafficNone: 'No visits are counted in these days yet.',
  },
  cant: {
    funnel: 'The funnel did not load, so there is nothing to read yet. Try again.',
    google: 'Google’s numbers did not load, so there is nothing to read yet. Try again.',
    traffic: 'The traffic numbers did not load, so there is nothing to read yet. Try again.',
  },
  // CVL-942 (owner, 18 Nov: "brief generating … once a Brief is generated it says review brief … the rationale behind
  // it, the META TITLE / DESCRIPTION … based on best practice … with edit"; the owner's pick: beside the work).
  brief: {
    step: '{stage} · step {n} of 4',
    ready: 'Ready to review',
    none: 'No brief for this search yet.',
    review: 'Review brief',
    close: 'Close brief',
    full: 'Open the full brief',
    edit: 'Edit',
    forPage: 'For your page {path}',
    forNew: 'For a new page',
    made: 'made {date}',
    parts: 'Parts of this brief',
    nav: { why: 'Why', google: 'On Google', outline: 'Outline', questions: 'Questions', searches: 'Searches', fill: 'Fill in', how: 'Sources' },
    why: 'Why this brief',
    google: 'How it shows on Google',
    outline: 'Page outline',
    questions: 'Questions it answers',
    searches: 'Searches to work in',
    fill: 'Only you can fill in',
    mainHeading: 'Main heading',
    chars: '{n} characters',
    fits: 'fits {min} to {max}',
    over: '{n} over {max}: Google may cut the end',
    under: '{n} under {min}: room to say more',
    hasSearch: 'has the search',
    noSearch: 'does not have the search',
    practice: 'Best practice: a title of 30 to 60 characters with the search in it, and a description of 120 to 160.',
    whyViews: 'Google showed this page {views} in the last 28 days, and {clicks} came from it.',
    time: '{n} time',
    times: '{n} times',
    visit: '{n} visit',
    visits: '{n} visits',
    whyPosition: '“{query}”, its most-shown search, sits at position {position}.',
    whyWords: 'The top {of} pages run about {median} words in the middle; yours has {yours}.',
    whyWordsNew: 'The top {of} pages run about {median} words in the middle.',
    whyQuestions: '{n} of the {of} top pages answer questions on the page.',
    whyGap: '{agree} of {of} top pages do this and yours does not: {item}.',
    whyGapNew: '{agree} of {of} top pages do this: {item}.',
    nothing: 'Nothing here for this brief.',
    notWritten: 'The suggestions for this page are not written yet. Open the full brief to see why.',
    add: 'Add',
    skip: 'Skip',
    added: 'Added',
    skipped: 'Skipped',
  },
} as const;

/* [removed when published: a note that named a real site or a private business detail] */
export const SEO_FIRST_RUN = {
  now: {
    crawl: 'Site audit is reading your site now.',
    crawlPages: 'Site audit is reading your site now: {pages} so far.',
    enrich: 'Finding the searches your pages can win.',
    competitors: 'Finding who competes with you for those searches.',
    opportunities: 'Choosing what to write first.',
    briefs: 'Writing your first content briefs.',
  },
  next: 'Next: {steps}.',
  steps: { enrich: 'keywords', competitors: 'competitors', opportunities: 'what to write first', briefs: 'content briefs' },
  noDemandBriefs: 'No searches with measurable demand yet: briefs start once Search Console or the keyword data finds some.',
  noDemandCompetitors: 'No searches with measurable demand yet: competitors show once Search Console or the keyword data finds some.',
  connectSearchConsole: 'Connect Search Console',
  addSearches: 'Add searches',
  gscNext: 'Next read of Search Console: {at}.',
} as const;
/** CVL-532: SEO_FIRST_RUN.gscNext for an ISO time ("Next read of Search Console: Nov 1, 02:20 UTC."), or null. The room
 *  (first-run.js) and cvl_seo_flow say it alike (#1913 review). */
export const gscNextLine = (at: string | null | undefined): string | null => {
  const d = new Date(at ?? '');
  if (Number.isNaN(d.getTime())) return null;
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return SEO_FIRST_RUN.gscNext.replace('{at}', `${day}, ${d.toISOString().slice(11, 16)} UTC`);
};

/** GRW-3 (D29): the sign-in buttons' pressed words, in their own small module for /app's first download. */
export { SIGN_IN };

/** CVL-540 (owner 2026-10-27, GLOSSARY D33): SEO reports sell credits, so this page says "credits" (D24a's exception). */
export const SEO_REPORTS = {
  balance: 'Credits left',
  perPage: 'credit a page',
  buy: 'Buy credits',
  packFor: 'for',
  creditsWord: 'credits',
  address: 'Website address',
  pages: 'Pages to read',
  run: 'Get the report',
  upTo: 'Uses up to',
  payRead: "You pay only for the pages read, and your plan's free pages go first.",
  rule: `Up to ${FREE_SCAN_PAGES} pages: free. More: uses your plan's pages, then credits.`,
  freeScan: 'Free scan',
  yours: 'Your reports',
  empty: 'No reports yet. Type a website above to get your first one.',
  running: 'Reading pages',
  ready: 'Ready',
  failed: 'Did not finish',
  open: 'Open',
  back: 'Back to reports',
  pageRead: 'page read',
  pagesRead: 'pages read',
  notReady: 'The report shows here when it finishes.',
  freeLeft: 'free pages left this month',
  held: 'held by crawls still running',
  owed: 'Below zero: a pack pays this off first.',
  // CVL-616: an opened report — its tabs, a report the crawler has dropped, and its pages a page at a time.
  of: 'of',
  issuesTab: 'Issues',
  pagesTab: 'Pages',
  // CVL-602 slice 2 (card: "all to-dos with filters (severity, page)"; SEO v2 Lead's ruling 7 Nov: the crawler's
  // categories filter too): the report's filter bar. A page's to-dos come from each finding's examples.
  filterLabel: 'Filter the to-dos',
  filterAll: 'All',
  filterPage: 'Page',
  filterAllPages: 'All pages',
  filterExamples: 'Examples only: a to-do can be on more pages than its examples.',
  filterNone: 'No to-dos match these filters.',
  gone: 'The crawler no longer keeps this report',
  goneText: 'It finished before reports were saved, and the crawler has since dropped it. Run it again for a new one.',
  pagesGone: "The crawler no longer keeps this report's pages. The issues above are saved. Run it again to list its pages.",
  runAgain: 'Run it again',
  pagesEmpty: 'No pages to list.',
  pagesError: 'The pages did not load. Try again.',
  showMore: 'Show more',
  crawlerQuiet: 'The crawler did not answer just now. Try again shortly.', // seo-competitor-audit.mjs CRAWLER_QUIET, the same words
} as const;

/** CVL-568 (owner Q8, 2026-10-29; docs/GLOSSARY.md SEO_REPORTS_BLOCK): /pricing#seo-reports, the free scan to credits in
 *  the order a site meets them; the header's "SEO reports" lands here. {pages} {perPage} {usd} {pack} are pricing-v2.ts
 *  SEO_REPORTS_PRICING and FREE_STEP, filled by staging/api/_lib/pricing-page-v2.mjs; none is typed. The free scan's
 *  title is SEO_REPORTS.freeScan and "credit a page" is SEO_REPORTS.perPage; the credits sentence reads as
 *  SCAN_CAP.credits does (pricing-seo-reports-cvl568.test.mjs pins both). D33 names this block as its exception. */
export const SEO_REPORTS_BLOCK = {
  title: 'SEO reports',
  freeScanTitle: SEO_REPORTS.freeScan,
  freeScanBody: 'Up to {pages} pages of any site, no account: a score and the issues to fix first.',
  freeScanLink: 'Run a free scan',
  accountTitle: 'Free account',
  accountBody: '{pages} pages a month in full, your site or any other, and every to-do. One crawl reads up to {crawl} pages (covers most websites). No card.', // CVL-872 (owner 2026-11-10; phrase Q-872cap 3): {crawl} is SEO_REPORTS_PRICING.crawlPages
  accountLink: 'Start free',
  creditsTitle: "More than your plan's pages",
  creditsBody: 'Credits buy more pages: {perPage} ' + SEO_REPORTS.perPage + ', ${usd} for {pack} credits. Pro raises the pages a month with each step (the table below).',
} as const;

/** CVL-560 (owner, 2026-10-28): the free scan's wall when the scan stopped at its cap and the site has more
 *  (docs/GLOSSARY.md SCAN_CAP). The page (Home Page/site/seo-audit-cap.js) and the MCP scan's `next` say them.
 *  {opened} and {listed} are the crawler's own pagesOpened and sitemapDeclared, never a guess. The numbers in the
 *  sentences are the plans' own (FREE_STEP.pagesPerMonth in pricing-v2.ts (CVL-568: what 0353 enforces with pricing v2 on), CREDITS_PER_CRAWLED_PAGE, the top-up pack), pinned in
 *  apps/web/tests/seo-audit-scan-cap.test.ts. */
export const SCAN_CAP = {
  headSitemap: 'We read {opened} of the {listed} pages your sitemap lists.',
  headNoSitemap: 'This free scan stops at {opened} pages. Your site has more.',
  join: 'Crawl up to 5,000 pages (covers most websites), free', // CVL-872 (owner Q-872cap 3)
  joinLine: 'A free account crawls up to 5,000 pages (covers most websites) a month: pages built in the browser opened in a real one, and every to-do. No card.',
  credits: 'Bigger than 5,000 pages? Credits buy more pages: 1 credit a page, $10 for 5,000.',
  continue: 'Continue this report in SEO reports',
} as const;

/* [removed when published: a note that named a real site or a private business detail]
 *  glance on /seo-audit, /agent-readiness and /webmcp (docs/GLOSSARY.md SCAN_STEPS). The pages say them through
 *  Home Page/site/seo-audit-steps.js (a static page cannot import them); apps/web/tests/seo-audit-steps.test.ts pins
 *  them. {n} is the crawler's pages read, {done}/{total} its AI-agent probes, {step} a step's word. */
export const SCAN_STEPS = {
  started: 'Started',
  reading: 'Reading pages',
  checking: 'Checking',
  agents: 'AI agents',
  done: 'Done',
  stopped: 'Stopped',
  timeLimit: 'Time limit',
  failed: 'Could not finish',
  markDone: 'Done',
  markNow: 'Now',
  markWaiting: 'Waiting',
  markNotReached: 'Not reached',
  pagesRead: '{n} pages read',
  pageRead: '1 page read',
  agentsOf: '{done} of {total}',
  stepOf: 'Step {n} of {total}: {step}',
  stepperLabel: 'The scan, step by step',
  details: 'Details',
  keepLink: 'You can close this tab: your result stays at this link.',
  youStopped: 'You stopped this scan.',
  stop: 'Stop',
  stopping: 'Stopping…',
  starting: 'Starting…',
} as const;

/** CVL-566 PR 2 (owner Q4/Q5, 2026-10-29): the free scan's wall, rewritten (docs/GLOSSARY.md SCAN_GATE). The page
 *  (Home Page/site/seo-audit-gate.js) says them; apps/web/tests/seo-audit-gate.test.ts pins them. {issues} is the
 *  scan's own count of to-dos ("1 issue", "4 issues"), {unchecked} and {listed} the crawler's sitemap count less
 *  the pages it opened, {opened} its pagesOpened, {site} the scanned address's host. The table's facts are the
 *  plans' and the crawlers' own: FREE_STEP.pagesPerMonth (pricing-v2.ts); the free scan sends renderJs false and checkLinks
 * [removed when published: a note that named a real site or a private business detail] */
export const SCAN_GATE = {
  // CVL-601 (owner 2026-10-30, Q1/Q2/Q4): the fixes are on the free result now, so the wall is the next step; the clean
  // PDF row is S8's (CVL-608, below); Free's pages are pricing v2's FREE_STEP (on in prod).
  headNext: 'Next: keep this audit and crawl up to 5,000 pages (covers most websites), free', // CVL-872 (owner Q-872cap 3)
  // CVL-872 S7 (Orch 2026-11-11, A; owner copy OK Q-872s7 before prod): a scan with no pages left unchecked to name
  // (no second line) gets the two checks the free scan never runs as its next step, in the table's own row names.
  headUncut: 'Next: check links to broken pages and pages built in the browser, free',
  headNone: 'See the rest, free',
  uncheckedSitemap: '{site}: {unchecked} of the {listed} pages your sitemap lists are not checked yet.',
  uncheckedSitemapOne: '{site}: 1 of the {listed} pages your sitemap lists is not checked yet.',
  uncheckedMore: '{site} has more pages than the {opened} this free scan reads.',
  colScan: 'This free scan',
  colAccount: 'Free account',
  rowPages: 'Pages',
  pagesAccount: 'Up to 5,000 pages (covers most websites) a month', // CVL-872 (owner Q-872cap 3)
  rowBrowser: 'Pages built in the browser',
  browserScan: 'Not opened',
  browserAccount: 'Opened in a real browser',
  rowLinks: 'Links to broken pages',
  linksScan: 'Not checked',
  linksAccount: 'Checked',
  rowList: 'This list',
  listScan: 'At this link, or downloaded', // owner 2026-10-31 ~17:15Z (CVL-607: the free result can be downloaded)
  listAccount: 'Kept in your account',
  rowCard: 'Card',
  cardScan: 'Not needed',
  cardAccount: 'Not needed',
  notChecked: 'What this free scan did not check',
  // CVL-608 (owner 2026-10-29 grill Q10 = A: no new price, the page rule only; Q17 defaults): the free result saved as
  // PDF. `watermark` is the card's own words, printed on every page without an account; the row names the clean PDF.
  rowPdf: 'Saved as PDF',
  pdfScan: 'Marked “Free scan by Convertlyft” on every page',
  pdfAccount: 'Clean, ready to send to a client',
  watermark: 'Free scan by Convertlyft',
} as const;

/** CVL-567 — the free scan email's link that opens a free account (owner Q4, 2026-11-01; docs/GLOSSARY.md
 *  SCAN_ACCOUNT_PENDING). The flag scan_email_account stays off until the owner says switch on. Said by
 *  scan-report-email.ts (emailButton, emailLine), ScanAccount.jsx (screenHeading, screenButton, haveAccount, dead) and
 *  Home Page/site/seo-audit-email.js (sentNote, mirrored; seo-audit-email-account.test.ts pins it). */
export const SCAN_ACCOUNT_PENDING = {
  emailButton: 'Open my free account',
  emailLine: "This button opens a free Convertlyft account for this address, with this scan already in it. It works once, within 24 hours, and we keep your address beside it until then. It is yours alone, so please don't forward this email; to share the result, use the link below.",
  screenHeading: 'Open your free account',
  screenButton: 'Open my free account',
  haveAccount: 'You already have an account with this address. Sign in and your scan will be waiting. If you never finished signing up, sign up again or reset your password.',
  dead: 'This link has expired or was already used. Run the scan again to get a new one.',
  sentNote: "We'll email the result to this address and keep it for 24 hours, so the email's button can open a free account for you.",
} as const;

/** CVL-566 (owner "do it all now", 2026-10-29; scan CRO report R6, R8): the free scan's two other places to sign
 *  up from (docs/GLOSSARY.md SCAN_OFFERS): the card while the scan runs, and the phone bar once the result has
 *  scrolled away. Home Page/site/seo-audit-offers.js and seo-audit.html say them; seo-audit-offers.test.ts pins them.
 *  "Save this result" is the claim a sign-up from these doors makes (?scan=, recordClaims); 5,000 is
 *  FREE_STEP.pagesPerMonth (pricing-v2.ts); {unchecked} is an exact sitemap count less the pages opened. */
export const SCAN_OFFERS = {
  waitHead: 'While this runs',
  waitBody: 'Save this result to a free account. It crawls up to 5,000 pages (covers most websites) a month, and opens pages built in the browser in a real browser. No card.',
  stickyCount: '{unchecked} pages not checked',
  stickyCountOne: '1 page not checked',
  stickyButton: 'Save this report, free',
} as const;

/** CVL-566 (owner "do it all now", 2026-10-29; scan CRO report R5): the free scan's score, big and banded
 *  (docs/GLOSSARY.md SCAN_SCORE). The page (Home Page/site/seo-audit-score.js) says them; seo-audit-score.test.ts
 *  pins them. The bands are ours and the page says so; {opened} {listed} {unscored} are the crawler's pagesOpened,
 *  an exact sitemapDeclared, and the second less the first. */
export const SCAN_SCORE = {
  bands: 'Our bands: 0–49 weak · 50–79 fair · 80–100 strong',
  gap: 'Score for {opened} of the {listed} pages your sitemap lists · {unscored} pages unscored',
  gapOne: 'Score for {opened} of the {listed} pages your sitemap lists · 1 page unscored',
  // CVL-606 (owner 2026-10-31, option B): the crawler's own re-run with the first to-dos fixed. {n} its count, {from}
  // and {to} the two scores' numbers as the crawler printed them.
  firstFixed: 'With the first {n} fixed: {from} → {to} — our audit score, not a traffic or revenue forecast',
  allFixed: 'With all {n} fixed: {from} → {to} — our audit score, not a traffic or revenue forecast',
  oneFixed: 'With it fixed: {from} → {to} — our audit score, not a traffic or revenue forecast',
  // CVL-599 (owner "blocked scans: inform user reason"; Orch 2026-11-03): pages a bot check or a rate limit answered
  // (the summary's notAssessedOpened: those of the pages opened) are not audited, and the lead line and the score's
  // label say so. {audited} = {opened} less {walled}.
  walledNote: '{audited} of {opened} pages audited · {walled} answered with a bot check or a rate limit instead of your site, so we could not assess them.',
  walledNoteOne: '{audited} of {opened} pages audited · 1 answered with a bot check or a rate limit instead of your site, so we could not assess it.',
  walledLabel: 'Score of the {audited} pages we could audit',
  walledLabelOne: 'Score of the one page we could audit',
  // A crawler that counts walled addresses but not which of them it opened: subtract nothing, count no pages.
  walledNoteUnknown: '{opened} pages opened · a bot check or a rate limit answered {walled} of the addresses we tried instead of your site, so we could not assess them.',
  walledNoteUnknownOne: '{opened} pages opened · a bot check or a rate limit answered 1 of the addresses we tried instead of your site, so we could not assess it.',
  walledLabelUnknown: 'Score of the pages we could audit',
  // CVL-775 (owner Q14, 8 Nov, "Approve as written"; "another error status" owner 9 Nov): opened pages that answered outside 2xx with a body (the summary's
  // nonOkOpened, walls not counted) are not audited either. {audited} = {opened} less {walled} less {nonOk}; the score's
  // label is walledLabel(One).
  errorNote: '{audited} of {opened} pages audited · {nonOk} answered with an error page (a 404, a server error or another error status), so we did not assess them.',
  errorNoteOne: '{audited} of {opened} pages audited · 1 answered with an error page (a 404, a server error or another error status), so we did not assess it.',
  walledErrorNote: '{audited} of {opened} pages audited · {walled} answered with a bot check or a rate limit instead of your site and {nonOk} with an error page, so we could not assess them.',
  // CVL-793 Q2 (owner "Go B", 5 Nov): beside every score, how much of the formula the crawl measured, {ran} of {total}
  // checks (the crawler's counts), and where to run the rest when a check did not run. No cap for what did not run.
  measured: 'Measured: {ran} of {total} checks',
  fullAudit: 'Run the full audit',
} as const;

/** CVL-793 Q2 (owner, 7 Nov): the MCP free-scan result's words (docs/GLOSSARY.md SCAN_SCORE_MCP), said in its text
 *  (public-scan-readout.ts scanText), not on the page, so SCAN_SCORE stays the page's words word for word. */
export const SCAN_SCORE_MCP = {
  // After SCAN_SCORE.measured when a check did not run: "A full crawl runs more checks: <site>/start". The free scan only.
  fullCrawl: 'A full crawl runs more checks',
} as const;

/** CVL-604 S4 core (owner Q12=A, 29 Oct; Orch rulings 8 Nov): the free scan's report while it runs (docs/GLOSSARY.md
 *  SCAN_SO_FAR). n = pages fetched, N = pages found (crawled + queued, at most the scan's cap): fetched urls, never the
 *  audited count, so the line goes away at done. */
export const SCAN_SO_FAR = {
  // Owner 10 Nov (Q#12 items 1-2): "read", not "found" ("25 of 25 pages found" at the end misread).
  found: 'so far · {n} of {N} pages read',
  foundOne: 'so far · 1 of 1 page read',
  read: 'so far · {n} pages read',
  readOne: 'so far · 1 page read',
  // The score card while the scan runs: the score exists only once the crawler sends it, at the end.
  scoreAtDone: 'The site score comes when the scan finishes.',
} as const;

/** CVL-607 (epic CVL-599 S7): what a shared result link says (docs/GLOSSARY.md SCAN_SHARE), in its share tags and on
 *  its card. staging/api/_lib/scan-share.mjs says them (a staging function cannot import this file);
 *  staging/tests/scan-share.test.mjs pins the two equal. {host} the scanned site, {score} the crawler's own overall,
 *  {pages} the pages it read. OWNER-APPROVED as written, 2026-10-31 ~17:15Z, typed in the Orchestrator. */
export const SCAN_SHARE = {
  title: '{host}: SEO score {score} of 100',
  description: '{host} scored {score} on Convertlyft’s free SEO audit of its first {pages} pages. See every to-do and how to fix it.',
  descriptionOne: '{host} scored {score} on Convertlyft’s free SEO audit of its first page. See every to-do and how to fix it.',
  imageAlt: 'SEO score of {host}: {score} of 100',
  imageLine: 'Free SEO audit · first {pages} pages',
  imageLineOne: 'Free SEO audit · first page',
  imageLineBare: 'Free SEO audit',
  imageFoot: 'convertlyft.example/seo-audit',
  // CVL-602 (card; the SEO v2 Lead's ruling, 7 Nov): the tab names the site first. The page's <title> on a finished,
  // scored result link, and the tab while the scan runs ({stage}: the run's own step words) or after it ended without a
  // score ({state}: Done or Stopped). og:title and twitter:title keep `title`.
  tabTitle: '{host} — {score}/100 · Free SEO audit',
  tabTitleSoFar: '{host} — {stage}, so far · Free SEO audit',
  tabTitleEnded: '{host} — {state} · Free SEO audit',
} as const;

/** CVL-602 slice 4 (the SEO v2 Lead's ruling, 7 Nov): the refused AI agents, named on the free result (docs/GLOSSARY.md
 *  SCAN_AGENTS). Home Page/site/seo-audit-result.js and seo-audit.html say them; seo-audit-agents-named-cvl602.test.ts
 *  pins them. Each refused agent's why is AGENT_ROWS' words. */
export const SCAN_AGENTS = {
  refused: 'Refused:',
  eachOne: 'Each one, and why',
} as const;

/** CVL-602 slices 2–3 (the SEO v2 Lead's ruling, 7 Nov: the report's own blocks): the free result's section nav, left on a
 *  wide screen and sticky tabs on a phone (docs/GLOSSARY.md SCAN_NAV). The labels are the blocks' own headings.
 *  seo-audit-report-nav-cvl602.test.ts pins them on the page. */
export const SCAN_NAV = {
  label: 'This report',
  score: 'Score',
  fixFirst: 'Fix these first',
  issues: 'Issues',
  pages: 'Pages',
  agents: 'AI assistants',
  clean: 'nothing to fix',
} as const;

/** CVL-607 (epic CVL-599 S7): the free result taken away (docs/GLOSSARY.md SCAN_EXPORT). Home Page/site/
 *  seo-audit-download.js says them; free-scan-export.test.ts pins them. copy, copied and copyRefused are the SEO room's
 *  own words (SEO_ROOM copyForDeveloper; copied; SiteAudit.jsx's refusal); the rest are OWNER-APPROVED 2026-10-31
 *  ~16:40Z, typed in the Orchestrator (csv, json, more, moreOne, and the CSV header). */
export const SCAN_EXPORT = {
  csv: 'Download CSV',
  json: 'Download JSON',
  copy: 'Copy for your developer',
  copied: 'Copied',
  copyRefused: 'This browser did not let the page copy.',
  more: '…and {n} more pages',
  moreOne: '…and 1 more page',
  colTodo: 'To-do',
  colSeverity: 'Severity',
  colPart: 'Score part',
  colPages: 'Pages affected',
  colExamples: 'Example pages',
  colFix: 'How to fix',
} as const;

/** CVL-601 review (owner, 2026-10-30): where the to-dos a free result does not name are (docs/GLOSSARY.md SCAN_RESULT).
 *  Home Page/site/seo-audit-result.js says them under the cards, only when the scan found more than it names;
 *  seo-audit-free-fixes.test.ts pins them. {found} is the severity counts' sum, {shown} the cards on screen. */
export const SCAN_RESULT = {
  countMore: 'This free scan found {found} to-dos and names {shown} here; the other {rest} are in the full audit, free.',
  countMoreOne: 'This free scan found {found} to-dos and names {shown} here; the other one is in the full audit, free.',
  countNone: 'This free scan found {found} to-dos; they are in the full audit, free.',
  countNoneOne: 'This free scan found 1 to-do; it is in the full audit, free.',
} as const;

/** CVL-562 (owner, 2026-10-28): a free scan's issue line opens to what the scan measured (docs/GLOSSARY.md
 *  SCAN_ISSUE). Home Page/site/seo-audit-issue.js says them; apps/web/tests/seo-audit-issue-open.test.ts pins them.
 *  {n} and {of} are the result's own pagesAffected and pagesMeasured (or pageCount), never a guess. pagesMeasured is the
 *  pages the check answered on (not the pages opened: 404s and shell pages are out), so it is "checked for it". */
export const SCAN_ISSUE = {
  onOf: 'Found on {n} of the {of} pages checked for it.',
  onOne: 'Found on the one page checked for it.',
  onPages: 'Found on {n} pages.',
  onPage: 'Found on 1 page.',
  siteWide: 'About the whole site, not one page.',
  pages: 'The pages it was on:',
  pagesSome: 'Some of the pages it was on:',
} as const;

/** CVL-562 (owner, 2026-10-28): what a click hit, named even when it has no text (docs/GLOSSARY.md CLICK_NAMES).
 *  The element's own words come first and are quoted; with none, these describe it from its markup. Said in a
 *  visit's steps (Live, Visits), Where people get stuck and the samples under it. apps/web/element-name-sql.mjs builds
 *  the names in SQL and mirrors this table (apps/web/tests/click-names-cvl562.test.ts pins the two). {name} is a form
 *  field's name attribute (the tracker sends no label or placeholder), never what was typed in it. */
export const CLICK_NAMES = {
  named: 'the {name} {kind}',
  unnamed: 'a {kind} with no name',
  withId: 'the {thing} #{id}',
  kinds: { box: 'box', list: 'list', tick: 'tick box', button: 'button' },
  things: { link: 'link', button: 'button', picture: 'picture', icon: 'icon', video: 'video', text: 'text', section: 'section' },
  bare: { link: 'a link', button: 'a button', picture: 'a picture', icon: 'an icon', video: 'a video', text: 'some text', section: 'a section' },
} as const;

/** CVL-519: the Site reviews page (docs/GLOSSARY.md REVIEWS; design-v3 G1–G22). `{name}` fills in, never inline. */
export const REVIEWS = {
  intro: 'Every month, every week, or for dates you pick.',
  kinds: { monthly: 'Monthly review', weekly: 'Weekly review', custom: 'Your dates' },
  states: { queued: 'Waiting its turn', making: 'Being made', ready: 'Ready', failed: "Couldn't make it", skipped: 'Not enough data' },
  open: 'Open',
  download: 'Download PDF',
  makeTitle: 'Make a review for your dates',
  from: 'From',
  to: 'To',
  make: 'Make review',
  presets: { last7: 'Last 7 days', last30: 'Last 30 days', lastMonth: 'Last month' },
  capLine: '{made} of {limit} made this month',
  left: '{left} more you can make',
  kept: '{kept} kept for your Monday and monthly reviews',
  resets: 'Starts again on {day} (UTC)',
  noneLeft: 'None left this month. Starts again on {day} (UTC).',
  needsRight: 'Only the owner, or someone the owner gave Use AI & paid scans, can make a review.',
  makingNote: 'Usually ready in a few minutes. It appears here when it is done.',
  failedNote: 'This did not count toward your 8.',
  empty: 'No reviews yet. Your first monthly review arrives on the 1st; you can make one for dates you pick now.',
  utc: 'Days are counted in UTC, the same as your AI app reads them.',
  loadFailed: 'Could not load your reviews.',
  retry: 'Retry',
  unavailable: 'Site reviews are not switched on for this site yet.',
  pages: '{n} pages',
  dates: '{from} to {to}',
  columns: { review: 'Review', days: 'Days (UTC)', state: 'State', pages: 'Pages' },
  home: { monthly: 'Your {month} review is ready', weekly: "Last week's review is ready", notNow: 'Not now' },
  pdf: {
    madeOn: 'Made on {day}',
    window: '{from} to {to} (UTC)',
    before: '{value} in the {days} days before',
    noBefore: 'No earlier days to compare with',
    shortTitle: 'The short version',
    counted: "Counted from this site's own visitors. Bots and your team's own visits are left out.",
    needMore: 'Not enough visits in these days to tell you anything about single pages: we need more data. The figures here are the whole site.',
    coverFloor: 'This site had {visits} visits in these days; most pages need about {floor} to say anything.',
    worthLater: 'What it\'s worth is in your monthly review.',
    surge: 'Visits were {times}× the days before, with no more results.',
    notMeasured: '{label}: not measured. {reason}',
    askAi: 'Ask your AI: “What were my visits, {results} and rate from {from} to {to}?”',
    ofVisits: 'of {n} visits',
    tableThese: 'These days',
    preparedBy: 'Prepared by {name}',
    noVisits: 'The tag recorded no visits in these days, so there is nothing to judge yet. Check that it is on every page: Settings › Install.',
    tableBefore: 'The {days} days before',
  },
  reasons: {
    ourSide: 'Something went wrong on our side while making it.',
    noSite: 'The site no longer exists.',
    tooBig: 'This site has too many visits to count these dates in one go yet.',
    badDates: 'These dates could not be read.',
    noVisits: 'No visits to make a rate of.',
    notSent: 'This review did not pass our checks, so it was not sent. It does not count toward this month’s reviews.',
    tooLittle: 'There was not enough data in these dates to write a review.',
    // CVL-939 (owner pick B, 16 Nov): no Search Console, no funnel and no visits by device for page 1. Names what is
    // missing instead of the dates. Owner wording check via the Orch (PR).
    noSearchNoGoal: 'There was not enough to write a review yet: connect Search Console or set a goal.',
    notFinished: 'We could not finish this review. It does not count toward this month’s reviews.',
  },
  email: {
    switchName: 'Site reviews',
    switchWhat: 'Your monthly review, and the reviews you ask for',
    switchPhrase: 'site review emails',
    monthlySubject: 'Your {month} review is ready',
    monthlyHeading: 'Your {month} review is ready',
    monthlyLead: 'What to fix, why, what it is worth and how we will check it, for {month} (UTC).',
    customSubject: 'Your review for {from} to {to} is ready',
    customHeading: 'Your review is ready',
    customLead: 'The review you asked for, {from} to {to} (UTC), is ready.',
    failedSubject: 'We could not make your review for {from} to {to}',
    failedHeading: 'We could not make your review',
    failedLead: '{reason} It did not count toward your 8, and you can ask again.',
    button: 'Open your reviews',
    noteMonthly: 'Every member of this site gets the monthly review. You can switch it off in Email updates.',
    noteAsked: 'You asked for this review.',
    footer: 'About {site}.',
    weeklyHeading: "Last week's review",
    weeklyReady: 'Your review of {from} to {to} (UTC) is ready.',
    weeklyOpen: 'Open it',
    weeklyLate: 'Last week\'s review is not ready yet; it will be on the Site reviews page.',
  },
  search: {
    title: 'Search and rivals',
    google: 'From Google, {from} to {to}: {clicks} clicks from {impressions} times shown, against {prevClicks} clicks from {prevImpressions} the period before.',
    fromSearch: 'Visits from any search engine, {from} to {to}: {visits}, with {results} {many}.',
    fromSearchVisits: 'Visits from any search engine, {from} to {to}: {visits}.',
    fromSearchNotCounted: 'Visits from any search engine, {from} to {to}: not measured; our counting began on {day}.',
    ownWindow: 'These search numbers cover their own 28 days, named above, which may not be the review\'s own days.',
    connect: 'Search Console is not connected, so Google\'s own numbers are not in this review. Connect it in SEO to add them.',
    waiting: 'Search Console is connected; Google\'s first numbers had not arrived for this review.',
    rivals: 'The sites that rank beside you most often',
    colRival: 'Site',
    colShared: 'Your money searches they rank on',
    colTop3: 'Of those, in the top 3',
    basis: 'Counted from the stored Google checks of your money searches, scored {day}.',
    noRivals: 'No rivals are stored for this site yet. SEO › Rivals finds them.',
    askAi: 'Ask your AI: “How did my site do in Google search, and who ranks beside me?”',
  },
  visitors: {
    title: 'Who visited',
    window: 'Counted from {from} to {to} (UTC).',
    colCountry: 'Country',
    colVisits: 'Visits',
    colFirst: 'First visits',
    colTime: 'Median time on site',
    rule: 'We mark a group "likely not shoppers" only when it brought at least {share} of all visits and at least {min} visits, none of them {did}, at least {first} were first visits, and the median visit lasted under {seconds} seconds. Nothing is taken out of any other figure.',
    marked: 'Likely not shoppers: {group}, {visits} visits. Without them, the site had {without} visits and {converted} {many} ({rate}).',
    fromCountry: 'the visits from {key}',
    landingOn: 'the visits that landed on {key}',
    none: 'No group looked like anything but shoppers under this rule.',
    askAi: 'Ask your AI: “Where did my visits come from from {from} to {to}, and which of them bought?”',
  },
  checkout: {
    title: 'The way to buy, checked',
    window: 'Counted from {from} to {to} (UTC).',
    presses: '{unanswered} of {presses} presses of Add to cart were not followed by an item in the cart.',
    pressesNone: 'Every press of Add to cart was followed by an item in the cart.',
    notMeasured: 'Not measured: this shop has more cart events in a single day than one read can look through in time, so the presses and checkouts are not counted here yet.',
    notMeasuredFailed: 'Not measured: the presses and checkouts could not be read in full this time, so none are shown rather than part of them.',
    buttons: 'By the button pressed',
    colButton: 'Button',
    colPage: 'Pressed on',
    colPresses: 'Presses',
    colNotFollowed: 'Not followed by an item in the cart',
    colNotFollowedShort: 'Not followed',
    otherPages: 'Other pages',
    noWords: 'A button with no words',
    buttonsNote: 'The button is in the shop\'s own words. Where the tag did not read the button pressed, a press shows its form\'s first button.',
    buttonsMore: 'The buttons pressed least are not all listed, so a button\'s count can be a little short; every press still counts in the totals above.',
    byValue: 'Checkouts and orders by cart value ({currency})',
    colValue: 'Cart value',
    colCheckouts: 'Checkouts',
    colOrders: 'Orders',
    colRate: 'Order rate',
    read: 'Read down the table: where the order rate falls, look at what changes at that cart value, such as a delivery fee or a minimum order.',
    askAi: 'Ask your AI: “How do my checkouts and orders change with cart value from {from} to {to}?”',
  },
  errors: {
    title: 'Errors your visitors hit',
    note: 'Errors seen from {from} to {to} (UTC). People and visits count every time since the error first appeared. Errors from apps and browsers are left out.',
    colError: 'Error',
    colFirst: 'First seen',
    colPeople: 'People',
    colBuying: 'Visits on a page where people buy',
    fix: 'Next step: open each one in Site health › Errors for the page, the browser and the line it came from.',
    askAi: 'Ask your AI: “Which errors did my visitors hit from {from} to {to}?”',
  },
  recheck: {
    title: "Last review's pages, checked again",
    window: 'Named in your review of {from} to {to} (UTC).',
    still: 'Still below pages of its kind',
    cleared: 'No longer below pages of its kind: a change seen, not proof it is fixed',
    unjudged: 'Too few visits this time to check again',
    new: 'New: below pages of its kind, not named last time',
    colPage: 'Page',
    colNow: 'Now',
  },
  pageItems: {
    titleBelow: 'Where fewer visits {did} than on pages of their kind',
    titleAbove: 'What is working: where more visits {did} than on pages of their kind',
    window: 'Counted from {from} to {to} (UTC), by the page a visit landed on.',
    colPage: 'Page',
    colKind: 'Kind',
    colHad: 'Visits and {many}',
    colExpected: "Expected at its kind's rate",
    colChance: 'Could it be luck?',
    strong: 'Less than 1 in 100',
    watch: 'Less than 1 in 20, worth watching',
    worth: "Worth: about {short} more {many} if these pages did as well as their kind (Estimate: each page's visits × its kind's rate, less what it had).",
    fix: 'Next step: open each page beside your best page of the same kind and compare what a visitor sees first.',
    check: 'How we will know: the next review reads these pages against their kind again.',
    none: 'No landing page did much better or worse than pages of its kind in these days.',
    notJudged: 'Too few visits per page to judge single pages against their kind: we need more data.',
    askAi: 'Ask your AI: “Which of my landing pages did worse than pages of their kind from {from} to {to}?”',
    chartHad: 'Had',
    chartExpected: "Expected at its kind's rate",
    shotCaption: '{path} on a phone',
    shotNote: 'Pictures of these pages as our crawler saw them on a phone. They show what a visitor sees first, not where visitors tapped.',
  },
  // CVL-519 (owner, 28 Oct): the v4 deck's words, live for every site (deck.ts)
  deck: {
    markName: 'convertlyft',
    tags: { est: 'ESTIMATE', meas: 'MEASURED', nm: 'NOT MEASURED' },
    coverEyebrow: '{kind} · {window}',
    coverLine: 'Where your visitors {did}, where they did not, and what to change first.',
    made: 'Made on {day} · every number traceable to a reading of this site',
    shortEyebrow: 'The short version',
    shortTitleMany: '{count} things to change, in the order to take them',
    shortTitleOne: 'One thing to change, from these days',
    shortTitleNone: 'Nothing stood out to change in these days',
    shortNone: 'No landing page, button or error stood out against the rest of the site in these days.',
    colChange: 'What to change',
    colWorth: 'Worth',
    colWho: 'Who',
    colCheck: 'How we will know',
    worthWeekly: 'In your monthly review',
    findingEyebrow: 'To-do {no} · {kind}',
    kindPage: 'a landing page',
    kindCart: 'add to cart',
    kindError: 'an error',
    saw: 'SAW',
    compared: 'COMPARED',
    plain: 'IN PLAIN WORDS',
    ruled: 'RULED OUT',
    worth: 'WORTH',
    fix: 'FIX',
    check: 'CHECK',
    had: 'Had',
    expected: 'Expected',
    pageTitle: '{path} turned {had} of {visits} visits into {many}; pages of its kind would have made {expected}',
    pageHeroNote: '{many} it had, against what {kind} make of the same visits',
    pageSaw: '{visits} visits landed on {path}; {had} of them {did}.',
    pageCompared: 'At the rate of {kind} on this site, the same visits would have made {expected} {many}.',
    pageRuled: 'Not luck: {chance} that a gap this size is chance.',
    pageWatch: 'Worth watching: less than 1 in 20 that a gap this size is chance, too few to call it more.',
    pageWorth: 'About {short} {many} in these days',
    pageMethod: 'Its visits × its kind\'s rate, less what it had.',
    cartTitle: '{unanswered} of {presses} presses of “{button}” on {kind} were not followed by an item in the cart',
    cartHeroNote: 'of the presses of “{button}” were not followed by an item in the cart',
    cartSaw: '{presses} presses of “{button}” on {kind}; {unanswered} had no item reach the cart within a minute.',
    cartCompared: 'Across every add-to-cart button on the site: {unanswered} of {presses} presses were not followed.',
    cartWorth: 'Not measured: a failed add and an add the shop\'s pixel did not report look the same here.',
    cartFix: 'Press it on a phone and on a desktop, and watch whether the item reaches the cart.',
    cartCheck: 'The next review counts these presses again.',
    errTitle: '{people} people hit “{error}”',
    errHeroNote: 'people since it first appeared on {first}',
    errSaw: '{people} people hit it; {buying} of their visits were on a page where people buy.',
    errWorth: 'Not measured: an error does not say how many it stopped.',
    errCheck: 'The next review reads this error\'s people again.',
    whoPages: 'Whoever edits your pages',
    whoCart: 'Your developer',
    whoErrors: 'Your developer',
    actionsEyebrow: 'Do these next',
    actionsTitle: 'What to do, who does it, and how the next review will know',
    mcpEyebrow: 'The same answers in your AI app',
    mcpTitle: 'Ask your AI app these, and it reads the same numbers',
    visitorsTitle: '{key} brought {share} of the visits',
    visitorsMarkedTitle: '{count} groups of visits look like people who were not shopping',
    belowTitle: '{count} landing pages turned fewer visits into {many} than pages of their kind',
    aboveTitle: '{count} landing pages turned more visits into {many} than pages of their kind',
    checkoutValuesTitle: 'Checkouts and orders by cart value',
    errorsTitle: '{people} people hit “{error}”',
    searchTitle: 'Google sent {clicks} clicks in its last 28 days, against {prev} the 28 before',
    recheckTitle: '{still} of the {named} pages named last time are still below their kind',
    shotsTitle: 'What a visitor sees first on these pages, on a phone',
    visitorsMarkedTitleOne: 'One group of visits looks like people who were not shopping',
    belowTitleOne: 'One landing page turned fewer visits into {many} than pages of its kind',
    aboveTitleOne: 'One landing page turned more visits into {many} than pages of its kind',
    insideTitle: 'Inside this review',
  },
} as const;

/**
 * CVL-646 (Ask S3, review S3/S4 r2): the server's own line under Ask's answer after a change Ask tried did not run, one
 * per change, keyed by the write tool (GLOSSARY.md ASK_NOT_CHANGED; draft words, owner question logged).
 */
export const ASK_NOT_CHANGED = {
  line: 'Not changed yet: {change} waits for you to press Apply.',
  noRight: 'Not changed: your seat can\'t make {change}. The workspace owner can change that.',
  notHere: 'Not changed: Ask can\'t make {change} from here.',
  anyChange: 'this change',
  cvl_create_funnel: 'the new funnel',
  cvl_rename_funnel: 'the funnel’s new name',
  cvl_set_rank_tracking: 'tracking these keywords',
  cvl_draft_swap: 'the change to try',
  cvl_disable_swap: 'stopping the change you are trying',
  cvl_add_board_item: 'the new to-do',
  cvl_set_board_status: 'the to-do’s new status',
  cvl_remember: 'the note for Ask to keep',
  cvl_run_crawl: 'the new crawl of your site',
  cvl_run_seo_pull: 'the fresh search data',
} as const;

/**
 * CVL-585 (owner grill Q10–Q11, 2026-10-29): the affiliate program's name everywhere public (the /affiliates page, the
 * footer), and the app's one link to it. Never "referral" or "tier". The figure is AFFILIATE_TERMS' (affiliates.ts).
 */
export const AFFILIATES = {
  name: 'Affiliates',
  menuItem: 'Earn 30% for a year',
  apply: 'Apply to join',
  earnings: 'What one customer earns you',
  steps: 'How it works',
  /** Owner Q105 (2026-11-03): the figure is AFFILIATE_TERMS.replyHours. */
  reply: 'We reply within 24 hours.',
  kit: 'Affiliate kit',
  kitJump: 'Jump to',
  kitCopy: 'Copy',
  kitCopied: 'Copied',
  kitCopyFailed: "Couldn't copy",
} as const;

/**
 * CVL-650 (Ask S6): how a question was routed, in the visible trail and the answer (GLOSSARY.md ASK_ROUTE). withoutRouter
 * is the owner's G14 wording; the rest are drafts pending owner Q49.
 */
/**
 * CVL-770 S24 (GLOSSARY.md ASK_PRESS, all new): a press card's shared words. The field and value words are read
 * through ask-press-words.ts (pressFieldWord / pressValueWord) by the server that records a card and the pane that
 * shows it; a field or value with no word here is never shown (the card is not offered).
 */
export const ASK_PRESS = {
  cardHead: 'Ask can make this change for you',
  willWrite: 'What it will write',
  empty: '(empty)',
  apply: 'Apply',
  applying: 'Applying…',
  applied: 'Applied: {change}.',
  applyStep: 'Applying {change}',
  whyAlways: 'Nothing changes until you press Apply.',
  whyUntrusted: 'Ask read text other people wrote in this conversation. Read every word before you press Apply.',
  expired: 'This change expired before it was applied. Ask again if you still want it.',
  stopped: 'Not applied: you pressed Stop.',
  refused: 'Not applied: Convertlyft refused this change, so nothing changed.',
  noSeat: 'Not applied: your seat can no longer make this change. The workspace owner can change that.',
  stale: 'Not applied: Ask read something new in this conversation after you pressed Apply. Ask again if you still want it.',
  unknown: 'Ask could not tell whether this was applied. Check {place} before you ask again.',
  askOff: 'Ask is off for this site now, so nothing was changed.',
  pressOff: 'Apply is off for this site now, so nothing was changed.',
  busy: 'Too many questions are running on this site. Press Apply again in a minute.',
  notSent: 'Apply didn\'t reach Convertlyft. Press it again.',
  applyQuestion: 'Apply: {change}',
  place: { cvl_remember: 'What Ask knows about this site', cvl_create_funnel: 'Funnels', anyChange: 'the page where that change shows' },
  field: {
    cvl_remember: { kind: 'Kind of note', statement: 'Note', from: 'From', to: 'To' },
    cvl_create_funnel: {
      name: 'Funnel name',
      event: 'Step {n}: what they did',
      path: 'Step {n}: page address contains',
      method: 'Step {n}: how they got in touch',
    },
  },
  value: {
    cvl_remember: { kind: { decision: 'Decision', preference: 'Preference', question: 'Open question' } },
  },
} as const;

export const ASK_ROUTE = {
  withoutRouter: 'picked without the router',
  steppedUp: 'Looking again, more carefully',
  hardFailed: 'This one needed more than Ask could work out this time. Here is what it found so far.',
  hardFailedNothing: 'This one needed more than Ask could work out this time.',
} as const;

// one name per line, alphabetical: keeps parallel PRs from conflicting here
/** The listed Shopify app (owner, 2026-11-03: approved and listed on the Shopify App Store). */
export const SHOPIFY_APP_LISTING = 'https://apps.shopify.com/convertlyft';
/**
 * The Shopify app's words (GLOSSARY.md SHOPIFY_APP): a Shopify store is sent to the app first, the two pastes kept as the
 * fallback. Each claim is the app's own (its home asks for App embeds; it connects the checkout pixel itself).
 */
export const SHOPIFY_APP = {
  cardTitle: 'Set up a Shopify store',
  install: 'Install from the Shopify App Store',
  appHow: 'Install the Convertlyft app, open it from your Shopify admin and switch Convertlyft on under App embeds in your theme. The app connects your checkout itself, so there is nothing to paste.',
  orPaste: 'Or paste it yourself',
  listing: 'Convertlyft on the Shopify App Store',
  openFromAdmin: 'Open Convertlyft from your Shopify admin, or install it from the Shopify App Store.',
} as const;

/** The official WordPress plugin (live on WordPress.org since 2026-10-19). */
export const WORDPRESS_PLUGIN_LISTING = 'https://wordpress.org/plugins/convertlyft/';
/** CVL-906: our Chrome extension's Chrome Web Store listing (id bpdfhcbmellnjgfjphamfflokibjkhhg). The one copy: the app's AI apps
 *  card and Site audit hint, and the website's Plugins page, import it. */
export const CHROME_EXTENSION_LISTING = 'https://chromewebstore.google.com/detail/convertlyft-%E2%80%93-free-seo-ai/bpdfhcbmellnjgfjphamfflokibjkhhg';
/** The /plugins page and the home hero's line (GLOSSARY.md PLUGINS). The Shopify button is SHOPIFY_APP.install. */
export const PLUGINS = {
  navItem: 'Plugins',
  title: 'Plugins: Convertlyft for WordPress, Shopify and Chrome',
  wpName: 'WordPress plugin',
  shopifyName: 'Shopify app',
  wpCta: 'Get it on WordPress.org',
  records: 'What it records and what it asks for',
  everyoneElse: 'Every other site: paste one snippet',
  stripWp: 'Official plugin on WordPress.org',
  stripShopify: 'Listed on the Shopify App Store',
  // CVL-906: the Chrome extension. What it does, its steps and its privacy lines are the store listing's own sentences
  // (apps/web/tests/fixtures/chrome-web-store-listing-2026-11-13.txt); these are the words around them.
  chromeName: 'Chrome extension',
  chromeCta: 'Get it on the Chrome Web Store',
  stripChrome: 'Listed on the Chrome Web Store',
  chromeOpen: 'Open the Chrome Web Store listing.',
  chromePrivacy: 'Privacy',
  chromeGet: 'Get the Chrome extension',
} as const;

/**
 * Home's "Get started" list (GLOSSARY.md GET_STARTED; owner, 2026-11-12: "for a new user get started … a check list …
 * connectors"). Its first three rows are the setup wizard's own steps, by their own names (wizard-logic.js WIZARD_STEPS).
 */
export const GET_STARTED = {
  title: 'Get started',
  ai: 'Your AI app',
  aiAct: 'Connect your AI',
  aiHelp: 'Your own Claude or ChatGPT can answer questions about this site. It can read your numbers. It cannot change your site.',
  aiDone: 'An AI app is connected to this site.',
  searchConsole: 'Google Search Console',
  searchConsoleAct: 'Connect Search Console',
  searchConsoleHelp: 'Shows which searches bring people to your site.',
  searchConsoleDone: 'Google Search Console is connected.',
  hide: 'Hide',
} as const;

/**
 * Setup's "Add the tag", one main action per platform (GLOSSARY.md SETUP_WAYS; owner, 2026-11-12: "look at the flow for
 * each one"). The WordPress steps are the /plugins page's own; the Shopify button and sentence are SHOPIFY_APP's.
 */
export const SETUP_WAYS = {
  builtWith: 'What is your site built with?',
  builtWithHelp: 'Pick it and the steps name the exact menu.',
  pasteOn: 'Paste one line into {platform}',
  copyLine: 'Copy the line.',
  pasteHere: 'In {platform}, paste it here: {placement}',
  publish: 'Publish or deploy the change, then open your site.',
  wpTitle: 'Use the WordPress plugin',
  wpWhat: 'The official plugin adds the tag for you, so there is no theme file to edit.',
  wpInstall: 'In your WordPress admin, go to Plugins → Add New, search for “Convertlyft”, then install and activate it.',
  wpCopy: 'Copy your site key.',
  wpKey: 'Copy my site key',
  wpPaste: 'In WordPress, go to Settings → Convertlyft, paste the key and press Save.',
  wpOpen: 'Open the plugin settings on your site. Sign in to WordPress if it asks. Your site key arrives filled in.',
  wpOpenCta: 'Open my WordPress settings',
  wpSave: 'Press Save.',
  wpOrKey: 'Or copy the key yourself',
  orPasteLine: 'Or paste the line yourself',
  copyGtm: 'Copy the Tag Manager version of the tag.',
  gtmPublish: 'Press Submit, then Publish, and open your site.',
  gtmToo: 'Google Tag Manager is on this site too.',
  viaGtm: 'Add it through Tag Manager',
  shopifyOneWorkspace: 'After you install, press Open full Convertlyft in the app in your Shopify admin and sign in with this account. If nothing has arrived here yet, this workspace is replaced by the store’s, so the store has one.',
  shopifyAppTag: 'If you installed the Convertlyft app on this store, that tag is the app’s. Open Convertlyft from your Shopify admin to see its numbers.',
  addToClaude: 'Add to Claude',
  addToClaudeHow: 'Claude opens with this site’s address filled in. Check it, press Add, then sign in and press Allow.',
  otherApps: 'ChatGPT, Cursor and other apps',
  firstQuestion: 'A first thing to ask',
  change: 'Change',
  customersOptional: 'Say where your customers are (optional)',
  moreCountries: 'You can add more countries later in SEO › Settings.',
} as const;

/**
 * The home page's stats card under the hero (GLOSSARY.md PLATFORM_STATS): each tile's words, under the figure the build
 * writes from GET /api/public/platform-stats (scripts/platform-stats-line.mjs), never typed into a page.
 */
export const PLATFORM_STATS = {
  events: 'events processed',
  visits: 'visits processed',
  websites: 'websites tracked or audited',
  audits: 'SEO audits run',
} as const;

/**
 * CVL-750 S2 (owner Q98, 3 Nov): Settings → Business facts, the one place each fact the site states is decided
 * (GLOSSARY.md BUSINESS_FACTS). What it recommends is the stored rule's (apps/web/business-facts-review.mjs).
 */
export const BUSINESS_FACTS = {
  title: 'Business facts',
  caption: 'What your site says about your business, read from its pages at each crawl. Nothing waiting here is used until you decide.',
  toDecide: 'To decide',
  decided: 'Decided',
  inUse: 'In use, found on your site',
  notUsedYet: 'Not used yet',
  recommend: 'Our recommendation',
  use: 'Use',
  dontUse: "Don't use as it is",
  editUnread: "Edit: we couldn't read this price for sure",
  readExactly: 'Read exactly from your {page} page',
  homePage: 'home',
  foundOn: 'Found on {page}',
  noAmount: 'No amount kept',
  fromPrice: 'From {price}',
  rangePrice: '{price} to {max}',
  confirmed: 'Confirmed',
  overridden: 'Your own value',
  hiddenFact: 'Not used',
  decidedBy: 'Decided by {who} on {date}',
  youWho: 'you',
  teammateWho: 'a teammate',
  pageOne: '1 page',
  pagesMany: '{n} pages',
  opened: 'The crawl on {date} opened {count}. Business facts are read from up to {cap} of them.',
  openedNoCount: 'Business facts are read from up to {cap} pages of the crawl on {date}.',
  factPages: 'Pages these facts came from',
  beyond: 'Pages beyond that were not read: facts on them are unknown, not absent.',
  noCrawl: 'No crawl has run yet, so there are no business facts to show.',
  noneYet: "No business facts yet. They are read from your site's pages at each crawl.",
  // CVL-750 S3: the answers on each card (GLOSSARY.md BUSINESS_FACTS, S3 table).
  yes: 'Yes',
  no: 'No',
  edit: 'Edit',
  change: 'Change',
  undo: 'Undo',
  save: 'Save',
  cancel: 'Cancel',
  addPrice: 'Add a price',
  serviceLabel: 'Service',
  amountLabel: 'Amount',
  currencyLabel: 'Currency',
  basisLabel: 'Price type',
  basisExact: 'Exact',
  basisFrom: 'From',
  basisRange: 'Range',
  maxLabel: 'Up to',
  unitLabel: 'Unit (optional)',
  noteLabel: 'Note (optional)',
  doneYes: 'Confirmed. It is used from now on.',
  doneNo: 'Not used. It stays here for your records.',
  doneEdit: 'Your own value is used from now on.',
  doneAdd: 'Added. It is marked as not on your site.',
  doneUndo: 'Undone.',
  doneRemoved: 'Removed. It is no longer used.',
  failed: "Couldn't save that. Try again.",
  siteSays: 'Your site says {value}',
  youSet: 'You set {value}',
  notOnSite: 'Not on your site',
  readOnly: 'Only the owner, or someone with the Tasks & recommendations right, can answer these.',
  // Review M1 of #2132: what a refused answer says, by the route's code (the page never shows the route's own text).
  errNotYours: "That fact is not one of this site's. Reload and look again.",
  errEditOnly: "We couldn't read this price for sure, so Yes is not offered: use Edit to set it.",
  errGone: 'That fact is no longer on your site.',
  errRemoved: 'That price was removed. Reload and look again.',
  errStale: 'This card changed since that answer. Reload and look again.',
  errNotReady: 'Saving answers is not set up yet. Try again later.',
  errValue: 'Check the price: an amount above 0, a currency from the list, a unit of 60 characters or fewer, and for a range a top amount above the lowest.',
  errNote: 'A note is 500 characters or fewer.',
  errSubject: 'Name the service, in 300 characters or fewer.',
} as const;

/** CVL-798: one AI agent's row, in the free tool's table (apps/web/src/dashboard/seo/ai-agents.js re-exports these
 *  as ROBOTS_WORDS and LIVE_WORDS) and in the MCP readout (public-scan-readout.ts). docs/GLOSSARY.md, "robots.txt on
 *  the AI-agent check". */
export const AGENT_ROWS = Object.freeze({
  robots: Object.freeze({
    allowed: 'robots.txt lets it in',
    blocked: 'robots.txt keeps it out',
    unknown: 'robots.txt was not read',
    // The crawler reads a robots.txt that did not answer 200 as an empty file,
    // so its rows say "allowed". That is no rule of the site's, and a table that
    // printed "lets it in" would be quoting a file that is not there.
    none: 'No robots.txt file was served',
  }),
  live: Object.freeze({
    reachable: 'Served when asked as this agent',
    blocked: 'Refused when asked as this agent',
    undetermined: 'Asked as this agent, and the answer could not be told',
    'not-probed': 'Not asked',
  }),
});

/** CVL-803 (owner Q15, 2026-11-08: "Label as our words"; docs/GLOSSARY.md CRO_CONSULTANT_PAGE): the caption of
 *  /cro-consultant-alternative's comparison table, whose Consultant rows describe a typical project without a source.
 *  Home Page/site/cro-consultant-alternative.html says it; site-consultant-table-caption-cvl803.test.ts pins it. */
export const CRO_CONSULTANT_PAGE = {
  tableCaption: 'How a typical consultant project works, in our words',
} as const;

/**
 * What counts as the site's result (owner rulings 15 Nov, to-do 10 and Q-S10; docs/GLOSSARY.md WHAT_COUNTS): the
 * "What counts as your result?" panel, opened from Home's note and from Setup, and its row in Settings → This site.
 * {a result} is the site type's word with its article ("an enquiry"); {n} a count; {name} what is listed.
 */
export const WHAT_COUNTS = {
  title: 'What counts as your result?',
  intro: 'Tick what counts as {a result} on this site. Each line is something your site sent us in the last 30 days, and how many times.',
  suggested: 'Suggested',
  countsNow: 'Counts now',
  times: '{n} times in the last 30 days',
  once: 'Once in the last 30 days',
  notSent: 'Not sent in the last 30 days',
  formsNote: 'A sent form counts only when it is for getting in touch or signing up: search boxes, log-ins and newsletter boxes never do.',
  forwardOnly: 'This counts from the moment you save. Past days are not recounted.',
  save: 'Count these from now on',
  saving: 'Saving…',
  saved: 'Saved. These count from now on.',
  readOnly: 'Only the owner or an admin can change what counts.',
  noneSent: 'Your site sent nothing in the last 30 days that could count.',
  cantLoad: "Can't load what counts right now.",
  notSaved: 'Not saved. Try again.',
  signedOut: 'You are signed out, so nothing was saved. Sign in again, then save.',
  close: 'Close',
  open: 'Choose what counts',
  nothingYet: 'Nothing counts as {a result} on this site yet.',
  countsAs: 'Counts as {a result}:',
  settingsLabel: 'What counts as a result',
  settingsHelp: 'What a visit has to do to count as your sale, enquiry or sign-up. A change counts from the moment it is saved; past days are not recounted.',
  remove: 'Remove',
  removeLabel: 'Remove {name}',
  removed: 'Removed. It stops counting from now on.',
  onlyOn: '{name}, only on {paths}',
  setByTeam: 'Set by our team. Ask us to change it.',
} as const;

export const OWNER_WORD_TABLES = {
  ACTIONS,
  AFFILIATES,
  AGENT_ROWS,
  AI_DID,
  ALERTS,
  ARCHIVE,
  ASK_NOT_CHANGED,
  ASK_PANE,
  ASK_PRESS,
  ASK_ROUTE,
  ATTRIBUTION,
  BUSINESS_FACTS,
  CAPTURE,
  CHROME_EXTENSION,
  CLICK_NAMES,
  CRO_CONSULTANT_PAGE,
  DAILY_LIMIT,
  DESK,
  ERROR_LANES,
  ERROR_STATES,
  EVIDENCE,
  EXTRA_VISITS,
  FORM_PURPOSES,
  FUNNEL_WORDS,
  GET_STARTED,
  GROUPS,
  KEEP_OUT,
  MEANINGS,
  PAGE_FORMS,
  PAGE_NORM,
  PLATFORM_STATS,
  PLUGINS,
  PRICING,
  RESULTS,
  REVIEWS,
  ROOMS,
  SCAN_ACCOUNT_PENDING,
  SCAN_AGENTS,
  SCAN_CAP,
  SCAN_EXPORT,
  SCAN_GATE,
  SCAN_ISSUE,
  SCAN_NAV,
  SCAN_OFFERS,
  SCAN_RESULT,
  SCAN_SCORE,
  SCAN_SCORE_MCP,
  SCAN_SHARE,
  SCAN_SO_FAR,
  SCAN_STEPS,
  SEARCH,
  SEO_ACTION,
  SEO_BRIEFS,
  SEO_DRAFT_EDIT,
  SEO_EMPTY,
  SEO_FIRST_AUDIT,
  SEO_FIRST_RUN,
  SEO_OVERVIEW,
  SEO_PUBLISHED,
  SEO_REPORTS,
  SEO_REPORTS_BLOCK,
  SEO_RESEARCH,
  SEO_ROOM,
  SEO_SETUP,
  SETUP_WAYS,
  SHELL,
  SHOPIFY_APP,
  SIGN_IN,
  SITE_NOUN,
  SOURCES,
  SOURCE_TABS,
  SPEED,
  STAGE_STEPS,
  START_PAGE,
  STUCK,
  TAGLINE,
  TODO_GROUPS,
  TODO_WORDS,
  UNITS,
  UPGRADE,
  WHAT_COUNTS,
  WORK,
} as const;
