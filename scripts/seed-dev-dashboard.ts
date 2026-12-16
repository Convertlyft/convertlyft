/**
 * LOCAL DEV SEED — NOT a production script, NOT a fixture used by tests.
 *
 * Fills the local pglite database (apps/web/.pgdata) with one synthetic
 * workspace whose traffic is dense enough that every dashboard surface renders
 * populated instead of showing its empty state. Every number it produces is
 * SYNTHETIC: it is generated here by a seeded PRNG, so nothing it writes may
 * ever be quoted as a measurement of anything.
 *
 * It writes through the REAL ingest route handler (apps/web/app/api/ingest)
 * rather than hand-rolling inserts, so stage resolution, revenue promotion,
 * sessionization and issue grouping are exactly the production ones. Replay
 * chunks, pointer points, connections, proposals, board items and change
 * markers go through their own shipped repository helpers for the same reason.
 *
 * pglite is SINGLE-PROCESS: stop the `cvlweb` dev server before running this,
 * or the data directory is held by another process.
 *
 * Usage, from the repo root:
 *   npx vite-node scripts/seed-dev-dashboard.ts            # reset + seed
 *   npx vite-node scripts/seed-dev-dashboard.ts --keep     # keep other workspaces
 */

// Must happen BEFORE any @convertlyft import: the driver picks pglite only
// when DATABASE_URL is absent, and lib/auth-provider asserts at module load.
process.env.NODE_ENV = 'development';
// L2: the CI timing harness seeds its throwaway Postgres (scripts/perf/local-stack.ts) through
// CVL_SEED_DATABASE_URL — a loopback URL only; anything else is refused before a connection is made.
const SEED_URL = process.env.CVL_SEED_DATABASE_URL;
if (SEED_URL && !['127.0.0.1', 'localhost'].includes(new URL(SEED_URL).hostname)) {
  throw new Error('CVL_SEED_DATABASE_URL must point at 127.0.0.1 or localhost');
}
delete process.env.DATABASE_URL; // the auth seam stays in development mode; the driver gets SEED_URL directly
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_ANON_KEY;
process.env.CONVERTLYFT_PG_DATA ??= 'apps/web/.pgdata';
process.env.CONVERTLYFT_SESSION_SECRET ??= 'dev-seed-session-secret-not-a-real-secret';
process.env.CONVERTLYFT_RATE_LIMIT = '1000000';

import { createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';

const db = await import('@convertlyft/db');
const { refreshDailyRollupsAll } = await import('../apps/web/rollup-mv-sql.mjs');
// ponytail: apps/web archived 2026-08-20; repoint when the new site lands
const { POST: ingest } = await import('../.archive/web/app/api/ingest/route');

// --- knobs -------------------------------------------------------------------

const OWNER_EMAIL = 'owner@convertlyft.dev';
const OWNER_PASSWORD = 'demo-password-not-a-secret';
const TEAMMATE_EMAIL = 'teammate@convertlyft.dev';
const INVITED_EMAIL = 'newhire@convertlyft.dev';
const WORKSPACE_NAME = 'Northwind Supply (dev seed)';
const SITE_URL = 'https://northwind-supply.example';

/** Days of history, ending today. */
const DAYS = 28;
/** Sessions on an ordinary day, before the weekday/trend wobble. */
const BASE_SESSIONS = 18;
/**
 * Yesterday is the day the digest reports on, and three of its detectors have
 * sample floors (>=50 entering sessions for a conversion verdict, >=30 vitals
 * readings for a regression). A campaign launch on the reported day is both
 * realistic and the only shape that clears them.
 */
const SPIKE_SESSIONS = 62;

const keepOthers = process.argv.includes('--keep');

// --- deterministic randomness ------------------------------------------------

let seedState = 0x9e3779b9;
function rnd(): number {
  seedState = (seedState + 0x6d2b79f5) | 0;
  let t = seedState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function pick<T>(items: readonly T[]): T {
  return items[Math.floor(rnd() * items.length)]!;
}
function weighted<T>(table: ReadonlyArray<readonly [T, number]>): T {
  const total = table.reduce((sum, [, w]) => sum + w, 0);
  let roll = rnd() * total;
  for (const [value, w] of table) {
    roll -= w;
    if (roll <= 0) return value;
  }
  return table[table.length - 1]![0];
}
function chance(p: number): boolean {
  return rnd() < p;
}
function between(lo: number, hi: number): number {
  return Math.round(lo + rnd() * (hi - lo));
}
/** Deterministic uuid v4 from the PRNG, so a re-run reproduces the same ids. */
function uuid(): string {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 32; i++) out += hex[Math.floor(rnd() * 16)];
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-4${out.slice(13, 16)}-8${out.slice(17, 20)}-${out.slice(20)}`;
}

// --- the site ----------------------------------------------------------------

const P = {
  home: '/',
  collection: '/collections/new-arrivals',
  lamp: '/products/aurora-floor-lamp',
  mug: '/products/harbor-stoneware-mug',
  shelf: '/products/linden-wall-shelf',
  cart: '/cart',
  checkout: '/checkout',
  contact: '/contact',
  guide: '/blog/lamp-care-guide',
  shipping: '/pages/shipping-and-returns',
} as const;

const PRODUCT_PATHS = [P.lamp, P.mug, P.shelf] as const;

interface Channel {
  channel_type: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
}

const CHANNELS: ReadonlyArray<readonly [Channel, number]> = [
  [{ channel_type: 'paid', utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'spring-lighting', utm_content: 'lamp-carousel' }, 20],
  [{ channel_type: 'paid', utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'brand-search' }, 12],
  [{ channel_type: 'paid', utm_source: 'facebook', utm_medium: 'paid_social', utm_campaign: 'retarget-cart' }, 9],
  [{ channel_type: 'organic_search', utm_source: 'google', utm_medium: 'organic' }, 22],
  [{ channel_type: 'direct' }, 16],
  [{ channel_type: 'email', utm_source: 'klaviyo', utm_medium: 'email', utm_campaign: 'weekly-edit' }, 10],
  [{ channel_type: 'social', utm_source: 'instagram', utm_medium: 'social' }, 7],
  [{ channel_type: 'referral', utm_source: 'thespruce.com', utm_medium: 'referral' }, 4],
];

const DEVICES: ReadonlyArray<readonly [string, number]> = [
  ['desktop', 50],
  ['mobile', 44],
  ['tablet', 6],
];

const COUNTRIES: ReadonlyArray<readonly [string, number]> = [
  ['AE', 26], ['GB', 18], ['US', 20], ['DE', 12], ['SA', 12], ['IN', 8], ['NL', 4],
];

const VIEWPORTS: Record<string, { w: number; h: number }> = {
  desktop: { w: 1440, h: 900 },
  mobile: { w: 390, h: 844 },
  tablet: { w: 820, h: 1180 },
};

const UA: Record<string, string> = {
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
  mobile: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
  tablet: 'Mozilla/5.0 (iPad; CPU OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/604.1',
};

/** The three bugs this synthetic store has. */
const EXCEPTIONS = {
  cartTotal: {
    type: 'TypeError',
    value: "Cannot read properties of undefined (reading 'total')",
    frames: [
      { fn: 'renderCartSummary', file: 'https://northwind-supply.example/assets/cart.9f21c4.js', line: 184, in_app: true },
      { fn: 'updateCart', file: 'https://northwind-supply.example/assets/cart.9f21c4.js', line: 92, in_app: true },
      { fn: 'dispatch', file: 'https://northwind-supply.example/assets/vendor.2b7a10.js', line: 3311, in_app: false },
    ],
  },
  payments: {
    type: 'PaymentError',
    value: 'Card tokenisation failed (status 402)',
    frames: [
      { fn: 'tokenise', file: 'https://northwind-supply.example/assets/checkout.4c8e0d.js', line: 421, in_app: true },
      { fn: 'submitPayment', file: 'https://northwind-supply.example/assets/checkout.4c8e0d.js', line: 388, in_app: true },
    ],
  },
  imageLoader: {
    type: 'ReferenceError',
    value: 'lazyload is not defined',
    frames: [
      { fn: 'initGallery', file: 'https://northwind-supply.example/assets/product.7d1a55.js', line: 57, in_app: true },
    ],
  },
} as const;

// --- clock -------------------------------------------------------------------

const now = new Date();
/** Midnight UTC of the day `daysAgo` days back. */
function dayStart(daysAgo: number): number {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return d.getTime() - daysAgo * 86_400_000;
}
function iso(ms: number): string {
  return new Date(ms).toISOString();
}

// --- ingest driver -----------------------------------------------------------

let sent = 0;
let failed = 0;

interface SendInput {
  key: string;
  eventKey: string;
  visitorId: string | null;
  at: number;
  props: Record<string, unknown>;
  country: string;
  device: string;
  ip: string;
  email?: string;
}

async function send(input: SendInput): Promise<void> {
  const req = new Request('http://localhost:7979/api/ingest', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': UA[input.device] ?? UA.desktop!,
      // The route deletes properties.country and re-reads it from the edge —
      // the only source it trusts — so geo has to arrive as a header.
      'x-vercel-ip-country': input.country,
      'x-forwarded-for': input.ip,
    },
    body: JSON.stringify({
      workspace_key: input.key,
      event_key: input.eventKey,
      visitor_id: input.visitorId,
      event_id: uuid(),
      occurred_at: iso(input.at),
      properties: input.props,
      ...(input.email ? { email: input.email } : {}),
    }),
  });
  const res = await ingest(req);
  if (res.status !== 202) {
    failed += 1;
    if (failed <= 5) console.error(`  ingest ${res.status}: ${await res.text()}`);
    return;
  }
  sent += 1;
  if (sent % 500 === 0) console.log(`  ...${sent} events`);
}

// --- workspace ---------------------------------------------------------------

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${scryptSync(password, salt, 32).toString('hex')}`;
}

const driver = await db.openDriver(SEED_URL ? { url: SEED_URL } : undefined);
/**
 * pglite holds a data directory EXCLUSIVELY, and every instance keeps its own
 * copy of what it has read. A second instance on the same directory therefore
 * writes into a parallel universe — and the route handlers below reach for
 * `getDb()`, which would open exactly that. Handing them this instance is what
 * makes the ingested events land in the database the dashboard then reads (it
 * is the same seam `apps/web/tests/helpers.ts` uses).
 */
db.setDbForTesting(new db.ConvertlyftDb(driver));
console.log(SEED_URL ? 'database: the local throwaway Postgres' : `pglite: ${process.env.CONVERTLYFT_PG_DATA}`);

if (!keepOthers) {
  // Every earlier dev experiment in this data dir, gone — so the dashboard the
  // workspace switcher opens is unambiguously the seeded one.
  for (const table of [
    'heatmap_points', 'replay_chunks', 'replay_recordings', 'conversion_postbacks',
    'events_v2', 'event_ids', 'issue_groups', 'sessions', 'visitors',
    'digests', 'digest_email_prefs', 'digest_email_log', 'change_markers', 'board_items',
    'connection_usage', 'connections', 'fix_ledger', 'proposals', 'operator_reports',
    'operator_runs', 'tenant_schedules', 'screenshots', 'source_maps', 'releases',
    'funnel_public_tokens', 'invites', 'event_mappings', 'stages', 'funnels',
    'workspace_members', 'workspaces',
  ]) {
    await driver.exec(`DELETE FROM ${table}`);
  }
  await driver.exec('DELETE FROM auth.users');
  console.log('cleared previous dev data');
}

const ws = await db.createWorkspace(driver, WORKSPACE_NAME, SITE_URL);
await db.applyFunnelTemplate(driver, ws.workspace_id, 'ecommerce');
await driver.exec(
  `UPDATE workspaces
      SET heatmap_enabled = true, replay_enabled = true,
          created_at = $2::timestamptz,
          data_floor = ($2::timestamptz AT TIME ZONE 'utc')::date
    WHERE id = $1`,
  [ws.workspace_id, iso(dayStart(DAYS - 1))],
);

const ownerId = randomUUID();
await db.createAuthUser(driver, ownerId, OWNER_EMAIL, hashPassword(OWNER_PASSWORD));
await db.addMembership(driver, ws.workspace_id, ownerId, 'owner');

const teammateId = randomUUID();
await db.createAuthUser(driver, teammateId, TEAMMATE_EMAIL, hashPassword(OWNER_PASSWORD));
await db.addMembership(driver, ws.workspace_id, teammateId, 'member');
await db.createOrGetPendingInvite(driver, ws.workspace_id, INVITED_EMAIL);

console.log(`workspace ${ws.workspace_id} (${WORKSPACE_NAME})`);

// --- traffic -----------------------------------------------------------------

interface SeededSession {
  sessionId: string;
  visitorId: string;
  device: string;
  country: string;
  startedAt: number;
  lastAt: number;
  entryPath: string;
  purchased: boolean;
  crashed: boolean;
  channel: Channel;
}

const sessions: SeededSession[] = [];
/** Visitors that came back — reused so returning traffic is real returning traffic. */
const knownVisitors: Array<{ id: string; country: string; device: string; email?: string }> = [];
const identified: Array<{ id: string; email: string; country: string; device: string }> = [];

const key = ws.public_key;

function sessionsForDay(daysAgo: number): number {
  if (daysAgo === 1) return SPIKE_SESSIONS;
  const dow = new Date(dayStart(daysAgo)).getUTCDay();
  const weekend = dow === 0 || dow === 6 ? -5 : 0;
  const trend = Math.round((DAYS - daysAgo) * 0.18);
  // Today is only partly through, so it carries a partial day of traffic.
  const partial = daysAgo === 0 ? 0.45 : 1;
  return Math.max(4, Math.round((BASE_SESSIONS + weekend + trend + between(-3, 3)) * partial));
}

async function seedSession(daysAgo: number, index: number, ofDay: number): Promise<void> {
  const spike = daysAgo === 1;
  const device = weighted(DEVICES);
  const vp = VIEWPORTS[device]!;
  // Roughly a working day's spread, in order, so `sessions.last_at` ordering is
  // the arrival order a real day has.
  const startedAt = dayStart(daysAgo) + Math.round((index / Math.max(1, ofDay)) * 15 * 3_600_000) + 6 * 3_600_000 + between(0, 600_000);
  const returning = knownVisitors.length > 20 && chance(0.22);
  const previous = returning ? pick(knownVisitors) : null;
  const visitorId = previous?.id ?? uuid();
  const country = previous?.country ?? weighted(COUNTRIES);
  const channel = spike
    ? weighted([[CHANNELS[0]![0], 60], ...CHANNELS.map(([c, w]) => [c, w] as const)])
    : weighted(CHANNELS);
  const sessionId = `s-${daysAgo}-${index}-${Math.floor(rnd() * 1e6).toString(36)}`;
  const ip = `203.0.${between(1, 254)}.${between(1, 254)}`;

  const base = (): Record<string, unknown> => ({
    session_id: sessionId,
    device_type: device,
    channel_type: channel.channel_type,
    ...(channel.utm_source ? { utm_source: channel.utm_source } : {}),
    ...(channel.utm_medium ? { utm_medium: channel.utm_medium } : {}),
    ...(channel.utm_campaign ? { utm_campaign: channel.utm_campaign } : {}),
    ...(channel.utm_content ? { utm_content: channel.utm_content } : {}),
    viewport_w: vp.w,
    viewport_h: vp.h,
  });

  let at = startedAt;
  const step = (ms: number): number => (at += ms);
  const emit = (eventKey: string, props: Record<string, unknown>, email?: string): Promise<void> =>
    send({ key, eventKey, visitorId, at, props: { ...base(), ...props }, country, device, ip, email });

  // The landing page. Weighted toward the pages the ecommerce template resolves
  // to Awareness (anything that is not a /products/ or /collections/ path), so
  // the funnel's first step stays its widest.
  const entryPath = spike
    ? weighted([[P.home, 40], [P.lamp, 24], [P.collection, 16], [P.shipping, 12], [P.mug, 8]])
    : weighted([
        [P.home, 46], [P.collection, 10], [P.lamp, 8], [P.mug, 5], [P.shelf, 4],
        [P.guide, 12], [P.shipping, 9], [P.contact, 6],
      ]);

  const firstTouch = {
    utm_source: channel.utm_source ?? null,
    utm_medium: channel.utm_medium ?? null,
    utm_campaign: channel.utm_campaign ?? null,
    landing_path: entryPath,
  };

  const visited: string[] = [];
  let engagedTotal = 0;

  async function visit(path: string, opts: { vitals?: boolean } = {}): Promise<void> {
    visited.push(path);
    await emit('pageview', {
      path,
      referrer: channel.channel_type === 'organic_search' ? 'https://www.google.com/' : '',
      ...(visited.length === 1 ? { first_touch: firstTouch } : {}),
    });

    // Core Web Vitals, as the tracker reports them once a page settles. The
    // reported day's lamp page is measurably slower — the regression the digest
    // is meant to notice. Every one of that day's lamp views reports, because
    // the detector refuses to judge a page on fewer than 30 readings and a
    // finding nobody can see is not worth seeding.
    const slow = spike && path === P.lamp;
    if (opts.vitals ?? (slow || chance(0.62))) {
      step(between(600, 2400));
      await emit('web_vitals', {
        path,
        lcp: slow ? between(3400, 5200) : between(1150, 2700),
        cls: Number((slow ? 0.06 + rnd() * 0.16 : 0.01 + rnd() * 0.07).toFixed(3)),
        inp: slow ? between(210, 460) : between(70, 190),
      });
    }

    const depth = between(28, 100);
    step(between(1500, 9000));
    await emit('scroll', { path, max_scroll: depth });
    const engaged = between(4_000, 95_000);
    engagedTotal = Math.max(engagedTotal, engaged);
    step(between(1500, 20_000));
    await emit('pageleave', { path, engaged_ms: engaged, max_scroll: depth });
  }

  const clickEl = (
    tag: string,
    over: Record<string, unknown> = {},
  ): Record<string, unknown> => ({ tag, nth: 1, classes: [], ...over });

  async function click(path: string, element: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<void> {
    await emit('autocapture', { path, type: 'click', elements: [element], ...extra });
  }

  await visit(entryPath);

  // The care guide is the page nobody uses: views, no interaction. Left that
  // way on purpose so the digest's dead-page detector has something true to say.
  const deadPage = entryPath === P.guide;

  if (!deadPage) {
    // A nav click is ANSWERED by the page it opens, inside the dead-click
    // classifier's one second — so it is only emitted when a navigation
    // actually follows it. Emitting it unconditionally made the site's main
    // nav link the busiest "dead click" on the CRO panel, which is exactly the
    // false positive that classifier is careful about.
    if (chance(0.66)) {
      step(between(800, 4000));
      await click(entryPath, clickEl('a', { id: 'nav-shop', text: 'Shop all' }));
      step(between(150, 600));

      const next = entryPath === P.home ? P.collection : pick(PRODUCT_PATHS);
      await visit(next);

      // Consideration in the ecommerce template is a SECOND product-path view in
      // the same session, so a comparison shopper has to actually compare.
      if (chance(0.4)) {
        step(between(1000, 6000));
        await visit(pick(PRODUCT_PATHS.filter((p) => p !== next)) ?? P.mug);
      }

      // Somebody checking delivery or reading the guide before they commit. It
      // is also what keeps Awareness the widest step: the ecommerce template
      // resolves a product-path pageview to Interest, never to Awareness, so a
      // funnel fed only product views reports more Interest than Awareness.
      if (chance(0.42)) {
        step(between(1000, 8000));
        await visit(weighted([[P.shipping, 5], [P.guide, 3], [P.contact, 2]]), { vitals: chance(0.3) });
      }
    }
  }

  const lastPath = visited[visited.length - 1]!;

  // Rage clicks: the add-to-cart button on the mug page does nothing for some
  // visitors, and they hit it four times in under a second.
  if (!deadPage && lastPath.startsWith('/products/') && chance(0.14)) {
    for (let i = 0; i < 4; i++) {
      step(i === 0 ? between(500, 3000) : 220);
      await click(lastPath, clickEl('button', { id: 'add-to-cart', text: 'Add to cart', classes: ['btn', 'btn-primary'] }));
    }
  }

  // Dead clicks: the shipping-estimate line looks tappable and is not. Placed
  // last in the session so nothing answers it inside the classifier's second.
  const deadClickHere = !deadPage && chance(0.11);

  // Newsletter / contact form.
  if (!deadPage && chance(0.16)) {
    const formPath = chance(0.5) ? P.contact : lastPath;
    step(between(1000, 5000));
    await emit('form_start', { path: formPath, form_id: formPath === P.contact ? 'contact-form' : 'newsletter', form_name: formPath === P.contact ? 'Contact us' : 'Newsletter signup' });
    if (chance(0.46)) {
      step(between(4000, 40_000));
      await emit('form_submit', { path: formPath, form_id: formPath === P.contact ? 'contact-form' : 'newsletter', form_name: formPath === P.contact ? 'Contact us' : 'Newsletter signup' });
    } else {
      step(between(6000, 30_000));
      await emit('form_abandon', { path: formPath, form_id: formPath === P.contact ? 'contact-form' : 'newsletter' });
    }
  }

  // The funnel. The reported day's checkout leaks: the same traffic reaches
  // checkout and fewer of them pay, which is what a payments bug looks like.
  let purchased = false;
  let crashed = false;
  const cartPath = lastPath.startsWith('/products/') ? lastPath : P.lamp;
  if (!deadPage && chance(spike ? 0.34 : 0.24)) {
    step(between(1000, 6000));
    await emit('add_to_cart', { path: cartPath, product_id: cartPath.split('/').pop(), quantity: between(1, 3) });
    await visit(P.cart, { vitals: false });

    if (chance(0.6)) {
      step(between(2000, 12_000));
      await emit('checkout', { path: P.checkout });
      await visit(P.checkout, { vitals: chance(0.4) });

      if (chance(spike ? 0.24 : 0.62)) {
        step(between(5000, 45_000));
        const amount = between(45, 480) + Number((rnd()).toFixed(2));
        await emit('purchase', {
          path: P.checkout,
          order_id: `NW-${between(10_000, 99_999)}`,
          amount,
          currency: weighted([['AED', 40], ['GBP', 22], ['USD', 26], ['EUR', 12]]),
        });
        purchased = true;
      } else if (spike && chance(0.5)) {
        // The bug itself, not merely its absence.
        step(between(2000, 9000));
        await emit('exception', {
          path: P.checkout,
          level: 'error',
          release: '2026.08.13-1',
          exception: EXCEPTIONS.payments,
          mechanism: { handled: false },
        });
        crashed = true;
      }
    }
  }

  // Identity + loyalty, for the people who bought.
  if (purchased && chance(0.55)) {
    const email = `shopper${between(100, 999)}@example.com`;
    step(between(500, 3000));
    await emit('identify', { path: P.checkout }, email);
    identified.push({ id: visitorId, email, country, device });
    if (chance(0.35)) {
      step(between(60_000, 400_000));
      await emit(chance(0.5) ? 'review' : 'referral', { path: lastPath, rating: between(4, 5) });
    }
  }

  // Background errors, on real pages, in real proportions.
  if (!crashed && !deadPage && chance(0.05)) {
    step(between(1000, 8000));
    const bug = lastPath === P.cart || lastPath === P.checkout
      ? EXCEPTIONS.cartTotal
      // The gallery bug only shipped in the last two days.
      : daysAgo <= 1 ? EXCEPTIONS.imageLoader : EXCEPTIONS.cartTotal;
    await emit('exception', {
      path: lastPath,
      level: 'error',
      release: daysAgo <= 1 ? '2026.08.13-1' : '2026.08.06-2',
      exception: bug,
      mechanism: { handled: false },
    });
    crashed = true;
  }

  if (deadClickHere) {
    step(between(2000, 8000));
    await click(lastPath, clickEl('span', { id: 'shipping-estimate', text: 'Estimated delivery: 3-5 days', classes: ['muted'] }));
  }

  const lastAt = at;
  const record: SeededSession = {
    sessionId, visitorId, device, country,
    startedAt, lastAt, entryPath, purchased, crashed, channel,
  };
  sessions.push(record);
  if (!returning) knownVisitors.push({ id: visitorId, country, device });
  void engagedTotal;
}

console.log(`seeding ${DAYS} days of traffic...`);
for (let daysAgo = DAYS - 1; daysAgo >= 0; daysAgo--) {
  const count = sessionsForDay(daysAgo);
  for (let i = 0; i < count; i++) await seedSession(daysAgo, i, count);
}
console.log(`  ${sent} events across ${sessions.length} sessions (${failed} rejected)`);

// --- arrival times -----------------------------------------------------------

/**
 * Ingest stamps `received_at` with the wall clock, so a 28-day backfill posted
 * in one minute arrives, as far as the daily rollups and the digest detectors
 * are concerned, entirely today. Aligning arrival with occurrence is what makes
 * the seeded history behave like history.
 */
await driver.exec('UPDATE events_v2 SET received_at = occurred_at WHERE workspace_id = $1', [ws.workspace_id]);

// issue_groups.first_seen / last_seen were stamped from the same wall clock,
// which would put every bug's first sighting inside the "New" window. Rebuilt
// from the events themselves, via the shipped fingerprint.
for (const bug of Object.values(EXCEPTIONS)) {
  const top = bug.frames.find((f) => f.in_app) ?? bug.frames[0]!;
  const fingerprint = db.issueFingerprint({
    type: bug.type,
    normalizedMessage: bug.value.replace(/0x[0-9a-fA-F]+/g, 'H').replace(/\d+/g, 'N').slice(0, 200),
    culprit: `${top.fn} (${top.file}:${top.line})`,
  });
  await driver.exec(
    `UPDATE issue_groups g
        SET first_seen = s.first_seen, last_seen = s.last_seen, event_count = s.n
       FROM (SELECT min(occurred_at) AS first_seen, max(occurred_at) AS last_seen, count(*)::int AS n
               FROM events_v2
              WHERE workspace_id = $1 AND event_key = 'exception'
                AND properties->'exception'->>'value' = $3) s
      WHERE g.workspace_id = $1 AND g.fingerprint = $2`,
    [ws.workspace_id, fingerprint, bug.value],
  );
}

// The gallery bug is fixed as far as the owner is concerned.
await driver.exec(
  `UPDATE issue_groups SET resolved = true
    WHERE workspace_id = $1 AND title LIKE 'ReferenceError%'`,
  [ws.workspace_id],
);

await driver.exec(
  `INSERT INTO releases (workspace_id, release, created_at)
   VALUES ($1, '2026.08.06-2', $2::timestamptz), ($1, '2026.08.13-1', $3::timestamptz)
   ON CONFLICT DO NOTHING`,
  [ws.workspace_id, iso(dayStart(8)), iso(dayStart(1))],
);

// --- session replay ----------------------------------------------------------

/**
 * Recordings for the most recent sessions, in the recorder's own wire format
 * (lib/replay-frames documents it): one full DOM snapshot, then the scrolls,
 * mutations, clicks and typing bursts the player scrubs through.
 */
function replayEvents(session: SeededSession): Array<Record<string, unknown>> {
  const vp = VIEWPORTS[session.device]!;
  const t = (ms: number): string => iso(session.startedAt + ms);
  const heading = session.entryPath === P.home ? 'Lighting that earns its place' : 'Aurora floor lamp';
  const dom = {
    i: 1, t: 'el', tag: 'body',
    c: [
      {
        i: 2, t: 'el', tag: 'header', class: 'site-header',
        c: [
          { i: 3, t: 'el', tag: 'a', id: 'logo', c: [{ i: 4, t: 'text', v: 'Northwind Supply' }] },
          { i: 5, t: 'el', tag: 'nav', c: [{ i: 6, t: 'el', tag: 'a', id: 'nav-shop', c: [{ i: 7, t: 'text', v: 'Shop all' }] }] },
        ],
      },
      {
        i: 8, t: 'el', tag: 'main',
        c: [
          { i: 9, t: 'el', tag: 'h1', c: [{ i: 10, t: 'text', v: heading }] },
          { i: 11, t: 'el', tag: 'img', masked_media: true, w: vp.w, h: Math.round(vp.h * 0.6) },
          { i: 12, t: 'el', tag: 'p', c: [{ i: 13, t: 'text', v: `\u25a2${between(40, 90)}` }] },
          { i: 14, t: 'el', tag: 'button', id: 'add-to-cart', c: [{ i: 15, t: 'text', v: 'Add to cart' }] },
          { i: 16, t: 'el', tag: 'input', input_type: 'email', value_len: 0 },
        ],
      },
    ],
  };
  const events: Array<Record<string, unknown>> = [
    { at: t(0), k: 'full', url: `${SITE_URL}${session.entryPath}`, w: vp.w, h: vp.h, scroll_y: 0, dom },
    { at: t(1400), k: 'scroll', y: 240 },
    { at: t(3100), k: 'scroll', y: 720 },
    { at: t(4200), k: 'click', i: 14, x: Math.round(vp.w * 0.34), y: 512 },
    {
      at: t(5200), k: 'mut',
      ops: [{ op: 'add', p: 8, b: null, n: { i: 20, t: 'el', tag: 'div', class: 'cart-toast', c: [{ i: 21, t: 'text', v: 'Added to your cart' }] } }],
    },
    { at: t(7400), k: 'input', i: 16, len: 12 },
    { at: t(9100), k: 'scroll', y: 180 },
    { at: t(11_800), k: 'click', i: 6, x: Math.round(vp.w * 0.72), y: 38 },
  ];
  if (session.crashed) {
    events.push({
      at: t(13_500), k: 'mut',
      ops: [{ op: 'add', p: 8, b: null, n: { i: 30, t: 'el', tag: 'div', class: 'error-banner', c: [{ i: 31, t: 'text', v: 'Something went wrong. Please try again.' }] } }],
    });
  }
  return events;
}

const replaySessions = sessions.slice(-26);
for (const session of replaySessions) {
  const events = replayEvents(session);
  const half = Math.ceil(events.length / 2);
  await db.storeReplayChunk(driver, ws.workspace_id, {
    session_id: session.sessionId,
    seq: 0,
    payload: JSON.stringify(events.slice(0, half)),
    occurred_at: iso(session.startedAt),
    truncated: false,
  });
  await db.storeReplayChunk(driver, ws.workspace_id, {
    session_id: session.sessionId,
    seq: 1,
    payload: JSON.stringify(events.slice(half)),
    occurred_at: iso(session.startedAt + 14_000),
    truncated: false,
  });
}
// The chunk store stamps arrival from each chunk's own occurred_at, which is
// what the list orders on (`last_at`, the LAST chunk's) and what retention is
// measured from — so seeded recordings age the way real ones do.
console.log(`  ${replaySessions.length} replay recordings`);

// --- pointer heatmap ---------------------------------------------------------

/**
 * Pointer points for the two pages the capture cron would photograph first.
 * They only DRAW once a page capture exists (the overlay needs an image to sit
 * on, and captures live in private Supabase storage), so locally these are
 * stored and unshown — seeded anyway so the lane is not empty the moment a
 * capture does land.
 */
let points = 0;
for (const session of sessions.slice(-140)) {
  if (session.device === 'tablet') continue;
  const vp = VIEWPORTS[session.device]!;
  const path = chance(0.5) ? P.home : P.lamp;
  const batch = Array.from({ length: between(4, 12) }, () => ({
    session_id: session.sessionId,
    path,
    // Clustered around the hero CTA and the nav, the way real pointers are.
    x_pct: Number(Math.min(99, Math.max(1, (chance(0.55) ? 34 : 72) + (rnd() - 0.5) * 22)).toFixed(2)),
    y_pct: Number(Math.min(99, Math.max(1, (chance(0.5) ? 28 : 62) + (rnd() - 0.5) * 26)).toFixed(2)),
    // Seeded as legacy rows: no page-relative position, as an older tracker
    // would have sent. The overlay renders these under the viewport model.
    page_y_pct: null,
    doc_h: null,
    viewport_w: vp.w,
    viewport_h: vp.h,
    // Narrowed by the `tablet` continue above; the lane only stores the two.
    device: session.device as 'desktop' | 'mobile',
    element_chain: path === P.home ? 'main>section>a#hero-cta' : 'main>button#add-to-cart',
    occurred_at: iso(session.startedAt + between(1000, 40_000)),
  }));
  const result = await db.insertHeatmapPoints(driver, ws.workspace_id, batch);
  points += result.stored;
}
console.log(`  ${points} pointer points`);

// --- connected channels ------------------------------------------------------

await db.bindConnection(driver, ws.workspace_id, 'google_ads', 'development', 'apn_dev_ads_01');
await db.setConnectionAsset(driver, ws.workspace_id, 'google_ads', 'development', '100-000-0001', 'Northwind Supply — 100-000-0001');
await db.bindConnection(driver, ws.workspace_id, 'google_analytics', 'development', 'apn_dev_ga4_01');
await db.setConnectionAsset(driver, ws.workspace_id, 'google_analytics', 'development', 'properties/100000001', 'GA4 — Northwind Supply');
await db.bindConnection(driver, ws.workspace_id, 'google_search_console', 'development', 'apn_dev_gsc_01');
// Connected, asset not chosen yet — the card's "which one belongs to this site" step.
await db.recordConnectionUsage(driver, ws.workspace_id, 'google_ads', 'retrieval', 'campaign_report');
// A channel that stopped working: the reauth the digest tells the owner about.
await db.bindConnection(driver, ws.workspace_id, 'google_my_business', 'development', 'apn_dev_gmb_01');
await db.markNeedsReauth(driver, ws.workspace_id, 'google_my_business', 'development', 'apn_dev_gmb_01');
console.log('  4 channel connections');

// --- approvals ---------------------------------------------------------------

const proposalSeeds = [
  {
    fixIdentity: 'google_ads:negative_keyword:free-lamp-repair',
    title: 'Add “free lamp repair” as a negative keyword',
    status: 'queued_for_approval',
    ownerNote: null,
    detail: { channel: 'google_ads', campaign: 'spring-lighting', term: 'free lamp repair', spend_usd: 214.4, conversions: 0 },
    daysAgo: 0,
  },
  {
    fixIdentity: 'google_ads:budget:brand-search',
    title: 'Move 15% of Spring Lighting budget to Brand Search',
    status: 'applied',
    ownerNote: null,
    detail: { channel: 'google_ads', from: 'spring-lighting', to: 'brand-search', share: 0.15 },
    daysAgo: 4,
  },
  {
    fixIdentity: 'google_ads:sitelink:shipping',
    title: 'Add a Shipping & returns sitelink',
    status: 'apply_failed',
    ownerNote: db.OWNER_NOTE_APPLY_FAILED,
    detail: { channel: 'google_ads', sitelink: '/pages/shipping-and-returns' },
    daysAgo: 6,
  },
] as const;

for (const seed of proposalSeeds) {
  const { id } = await db.enqueueProposal(driver, {
    workspaceId: ws.workspace_id,
    fixIdentity: seed.fixIdentity,
    title: seed.title,
    detail: seed.detail,
    baseline: { read_at: iso(dayStart(seed.daysAgo)), value: null },
    revertPlan: { op: 'restore', value: null },
  });
  await driver.exec(
    `UPDATE proposals
        SET status = $2, owner_note = $3, created_at = $4::timestamptz,
            state_entered_at = $4::timestamptz, updated_at = $4::timestamptz
      WHERE id = $1`,
    [id, seed.status, seed.ownerNote, iso(dayStart(seed.daysAgo) + 9 * 3_600_000)],
  );
}
console.log(`  ${proposalSeeds.length} proposals`);

// --- action board ------------------------------------------------------------

await db.createUserBoardItem(driver, ws.workspace_id, {
  title: 'Rewrite the delivery estimate so it stops looking like a button',
  path: P.lamp,
  at: iso(dayStart(2) + 10 * 3_600_000),
});
await db.createUserBoardItem(driver, ws.workspace_id, {
  title: 'Compress the hero image on the lamp page',
  path: P.lamp,
  at: iso(dayStart(5) + 14 * 3_600_000),
});

// --- change markers ----------------------------------------------------------

await db.createChangeMarker(driver, ws.workspace_id, {
  markedAt: iso(dayStart(9) + 11 * 3_600_000),
  note: 'Moved the add-to-cart button above the fold on product pages',
  source: 'button',
});
await db.createChangeMarker(driver, ws.workspace_id, {
  markedAt: iso(dayStart(2) + 15 * 3_600_000),
  note: 'Shipping cost now shown in the cart',
  source: 'button',
});

// --- rollups + digest --------------------------------------------------------

// The views while they are views, and the D2 tables beside them (or in their place, after D4).
await refreshDailyRollupsAll(driver);

const digest = await db.runDigestJob(driver, {
  asOf: new Date().toISOString(),
  workspaceId: ws.workspace_id,
});
const stored = await db.latestDigest(driver, ws.workspace_id);
console.log(
  `  digest ${stored?.digest_date}: ${stored?.findings.length ?? 0} findings ` +
    `(${(stored?.findings ?? []).map((f) => f.type).join(', ') || 'quiet'}), job ${JSON.stringify(digest)}`,
);

// Yesterday's digest too, so the board and the panel have a little history.
await db.runDigestJob(driver, {
  asOf: iso(dayStart(1) + 6 * 3_600_000),
  workspaceId: ws.workspace_id,
});

// --- receipt -----------------------------------------------------------------

const counts = await driver.query<{ label: string; n: number }>(
  `SELECT 'events' AS label, count(*)::int AS n FROM events_v2 WHERE workspace_id = $1
   UNION ALL SELECT 'sessions', count(*)::int FROM sessions WHERE workspace_id = $1
   UNION ALL SELECT 'visitors', count(*)::int FROM visitors WHERE workspace_id = $1
   UNION ALL SELECT 'issues', count(*)::int FROM issue_groups WHERE workspace_id = $1
   UNION ALL SELECT 'recordings', count(*)::int FROM replay_recordings WHERE workspace_id = $1
   UNION ALL SELECT 'pointer_points', count(*)::int FROM heatmap_points WHERE workspace_id = $1
   UNION ALL SELECT 'connections', count(*)::int FROM connections WHERE workspace_id = $1
   UNION ALL SELECT 'proposals', count(*)::int FROM proposals WHERE workspace_id = $1
   UNION ALL SELECT 'board_items', count(*)::int FROM board_items WHERE workspace_id = $1
   UNION ALL SELECT 'change_markers', count(*)::int FROM change_markers WHERE workspace_id = $1
   UNION ALL SELECT 'digests', count(*)::int FROM digests WHERE workspace_id = $1`,
  [ws.workspace_id],
);
console.log('\n--- seeded ---');
for (const row of counts) console.log(`  ${row.label.padEnd(15)} ${row.n}`);
console.log(`\n  workspace_id  ${ws.workspace_id}`);
console.log(`  public_key    ${ws.public_key}`);
console.log(`  sign in as    ${OWNER_EMAIL} / ${OWNER_PASSWORD}`);
console.log(`  read-only     ${TEAMMATE_EMAIL} / ${OWNER_PASSWORD}`);

db.setDbForTesting(null);
await driver.close();
