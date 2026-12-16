/**
 * CVL-474: the shop-journey reads. On 2026-10-23 an audit of a shop's journeys needed five readings no tool gave,
 * and they were read straight from the database; these give them to any workspace through the door instead:
 *
 *   cvl_page_baselines     how each kind of landing page sells, and which pages fall short of their kind
 *   cvl_checkout_values    orders by cart value at checkout (a free-delivery line shows as a jump)
 *   cvl_traffic_breakdown  visits by country, hour, device, source or landing page (traffic that cannot buy)
 *   cvl_site_search        what people search for, and whether they then open a product
 *   cvl_checkout_health    whether add to cart and payment answer
 *
 * Every figure is a count from apps/web/shop-journey-sql.mjs, shaped by shop-journey-math.ts; evidence measured.
 * Aggregates only. A window is UTC days (the doors' days), at most 31, and no read looks through more rows than
 * it can in time (JOURNEY_LIMITS): a window you named is refused with one that fits, a default one is shortened
 * and says so. A read that still runs out of time is refused the same way, never a 500.
 */
import { JOURNEY_LIMITS } from '../../../../packages/tools/src/shop-journey-tool-specs';
import {
  CHECKOUT_VALUES_SQL, ENTRY_PAGES_SQL, EVENT_DAYS_SQL, PAYMENT_SQL, PAY_TOP, PRESS_AFTER_S, PRESS_BEFORE_S, PRESS_BUTTONS_SQL, PRESS_SQL,
  SEARCH_ROWS, SITE_SEARCH_SQL, TRAFFIC_GROUPS, VIEWED_PATH_SQL, VISIT_DAYS_SQL, trafficSql, type TrafficGroup,
} from '../../../web/shop-journey-sql.mjs';
import { pagePathKey } from '../../../../packages/db/src/page-types/path-key';
import { REPORT_ZONE_SQL } from '../../../web/report-tz-sql.mjs';
import { MIN_SAMPLE, dayInstants, meetsFloor } from '../../../../packages/db/src/behaviour-rules';
import { pageTypeLookup, readTypeFilter } from './page-types';
import { buttonLabel } from '../../../../packages/db/src/page-types/tag-forms';
import { sourceLabel } from './sources';
import { ToolFailure, readLimit, readWindowChecked, spec, type McpTool, type ToolContext } from '../registry';
import { bucketCheckouts, fitDays, pageBaselines, shareOf, shownTerm, trafficRows, viewedAgainst, type EntryRow } from './shop-journey-math';

type Window = { from: string; to: string; time_zone: string };

const DAY = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const span = (w: Window) => Math.round((Date.parse(w.to) - Date.parse(w.from)) / DAY) + 1;
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** The window asked for, or the last `defaultDays` days to today; refused past JOURNEY_LIMITS.maxDays. */
async function askedWindow(args: Record<string, unknown>, ctx: ToolContext, defaultDays: number): Promise<{ window: Window; named: boolean }> {
  const named = args.from !== undefined || args.to !== undefined;
  const to = typeof args.to === 'string' ? args.to : new Date().toISOString().slice(0, 10);
  const from = typeof args.from === 'string' ? args.from : ISO_DAY.test(to) ? shift(to, -(defaultDays - 1)) : to;
  const window = await readWindowChecked({ from, to }, ctx, ctx.reportZone);
  const max = JOURNEY_LIMITS.maxDays;
  if (span(window) > max) {
    throw new ToolFailure(`a window is at most ${max} days here. Narrow from and to: from=${shift(window.to, -(max - 1))}&to=${window.to} fits.`, {
      code: 'bad_window', max_days: max, try: { from: shift(window.to, -(max - 1)), to: window.to },
    });
  }
  return { window, named };
}

const instants = (ctx: ToolContext, w: Window) => {
  const i = dayInstants(w.from, w.to, w.time_zone);
  return [ctx.workspaceId, i.from, i.to];
};

/**
 * The window a read may take: the one asked for when its rows fit the budget; a shorter one ending on the same day
 * when the caller did not name it (said in the note); otherwise a refusal naming one that fits. The rows are counted
 * day by day (index only), so the shorter window is exact, not an even-spread guess.
 */
async function fitted(ctx: ToolContext, asked: { window: Window; named: boolean }, budget: number, what: string,
  count: (params: unknown[], zone: string) => Promise<Array<{ d: string; n: number }>>): Promise<{ window: Window; note: string | null }> {
  const { window } = asked;
  const all = span(window);
  // One slot per day of the window, oldest first; the hour of slack either side counts toward its edge day.
  const perDay = Array<number>(all).fill(0);
  for (const r of await count(instants(ctx, window), window.time_zone)) {
    const i = Math.round((Date.parse(r.d) - Date.parse(window.from)) / DAY);
    perDay[Math.min(all - 1, Math.max(0, i))]! += Number(r.n);
  }
  const n = perDay.reduce((a, b) => a + b, 0);
  const fit = fitDays(perDay, budget);
  if (fit === all) return { window, note: null };
  const fits = fit >= 1 ? { from: shift(window.to, -(fit - 1)), to: window.to } : null;
  if (!asked.named && fits) {
    return {
      window: { ...fits, time_zone: window.time_zone },
      note: `Counted the last ${days(fit)}, not ${all}: this site has more ${what} than one read can look through in time (${n.toLocaleString('en-US')} over ${days(all)}; at most ${budget.toLocaleString('en-US')}). Name from and to for other days.`,
    };
  }
  throw new ToolFailure(
    `This site has more ${what} from ${window.from} to ${window.to} than one read can look through in time (${n.toLocaleString('en-US')}; at most ${budget.toLocaleString('en-US')}).${fits ? ` Ask for fewer days: from=${fits.from}&to=${fits.to} fits.` : ' Not even one day fits yet: this reading needs a stored daily count, which is not built.'}`,
    { code: 'window_too_large', rows: n, budget, ...(fits ? { try: fits } : {}) },
  );
}

const countEvents = (ctx: ToolContext, keys: string[]) => (p: unknown[], zone: string) =>
  ctx.db.query<{ d: string; n: number }>(EVENT_DAYS_SQL, [...p, keys, zone]);
const countVisits = (ctx: ToolContext) => (p: unknown[], zone: string) =>
  ctx.db.query<{ d: string; n: number }>(VISIT_DAYS_SQL, [...p, zone]);

const isTimeout = (e: unknown) =>
  (e as { code?: string })?.code === '57014' || /statement timeout|canceling statement/i.test(String((e as Error)?.message ?? e));

/** A read that runs out of time is a refusal with a shorter window, never a 500. */
async function inTime<T>(window: Window, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isTimeout(error)) throw error;
    const fewer = Math.max(1, Math.floor(span(window) / 2));
    const fits = { from: shift(window.to, -(fewer - 1)), to: window.to };
    throw new ToolFailure(`This could not be counted in time from ${window.from} to ${window.to}. Ask for fewer days: from=${fits.from}&to=${fits.to}.`, {
      code: 'window_too_large', try: fits,
    });
  }
}

const joinNotes = (...notes: Array<string | null | false | undefined>) => {
  const said = notes.filter((n): n is string => typeof n === 'string' && n !== '');
  return said.length === 0 ? {} : { limit: said.join(' ') };
};
const num = (v: unknown) => Number(v ?? 0);

function wholeArg(args: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const v = args[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new ToolFailure(`${key} must be a whole number from ${min} to ${max}.`, { code: 'bad_argument', field: key });
  }
  return v;
}

/** A page given by path or address, as its page type key (path-key.ts: no origin, query or trailing slash). */
function readPath(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 2048) throw new ToolFailure('path is a page address, like /collections/all.', { code: 'bad_argument', field: 'path' });
  return pagePathKey(v.trim());
}

/**
 * The forms a page's address takes in session_paths once lower-cased without its trailing slash (VIEWED_PATH_SQL):
 * the key itself and, for a key with characters a browser percent-encodes, that encoded form.
 */
function addressForms(key: string): string[] {
  let encoded = key;
  try {
    encoded = encodeURI(key).toLowerCase();
  } catch {
    // A lone surrogate cannot be encoded; the key alone is compared.
  }
  return [...new Set([key, encoded])];
}

// ── cvl_page_baselines ────────────────────────────────────────────────────────

export const pageBaselinesTool: McpTool = {
  ...spec('cvl_page_baselines'),
  async run(ctx, args) {
    const type = readTypeFilter(args);
    const minVisits = wholeArg(args, 'min_visits', MIN_SAMPLE, 1, 100_000);
    const limit = readLimit(args, 50, 200);
    const path = readPath(args.path);
    const asked = await askedWindow(args, ctx, JOURNEY_LIMITS.visitDefaultDays);
    // Only a page's views probe visit by visit (session_paths); the landing pages are one pass over the visits.
    const { window, note } = path === null ? { window: asked.window, note: null }
      : await fitted(ctx, asked, JOURNEY_LIMITS.viewedBudget, 'visits', countVisits(ctx));
    const p = instants(ctx, window);
    const [rows, viewedRows, typeOf] = await inTime(window, () => Promise.all([
      ctx.db.query<EntryRow>(ENTRY_PAGES_SQL, p),
      path === null ? Promise.resolve(null) : ctx.db.query<{ visits: number; converted: number }>(VIEWED_PATH_SQL, [...p, addressForms(path)]),
      pageTypeLookup(ctx),
    ]));
    const entries = rows.map((r) => ({ path: r.path, visits: num(r.visits), converted: num(r.converted) }));
    const out = pageBaselines(entries, (pth) => typeOf(pth)?.type ?? null, { minVisits, type });
    const noLanding = entries.filter((r) => r.path === '').reduce((n, r) => n + r.visits, 0);
    const site = entries.reduce((s, r) => ({ visits: s.visits + r.visits, converted: s.converted + r.converted }), { visits: 0, converted: 0 });
    const siteRate = shareOf(site.converted, site.visits);
    const seen = viewedRows?.[0];
    const viewed = path === null ? null : { path, ...viewedAgainst(site, { visits: num(seen?.visits), converted: num(seen?.converted) }) };
    return {
      evidence: 'measured' as const,
      window,
      attribution: 'landing page: where a visit that started in the window began, as Traffic › Sources counts it. converted: visits that bought or got in touch (on a shop, ordered).',
      site: { ...site, rate: siteRate },
      types: out.types,
      untyped: out.untyped,
      pages: out.pages.slice(0, limit).map((pg) => ({ path: pg.path, page_type: typeOf(pg.path), visits: pg.visits, converted: pg.converted, rate: pg.rate, expected: pg.expected, chance: pg.chance, tier: pg.tier })),
      pages_total: out.pages.length,
      truncated: out.pages.length > limit,
      min_visits: minVisits,
      ...(type !== null ? { type } : {}),
      ...(viewed !== null ? { viewed } : {}),
      tiers: 'expected = the page’s visits × its type’s rate (viewed: × the whole site’s rate). chance = the Poisson chance of a count at least this far from expected, on the side it fell. strong_below: under 1% with 5 or more expected; watch_below: under 5% with 3 or more expected; above: under 1% on the high side.',
      rates: `Rates are converted ÷ visits, null under ${MIN_SAMPLE} visits; a type under ${MIN_SAMPLE} visits has no rate and judges none of its pages.`,
      ...joinNotes(
        site.visits === 0 && 'No visits reached us in this window: not measured. That says what was recorded, not how the pages sell.',
        out.untyped.pages > 0 && `${out.untyped.pages} landing ${out.untyped.pages === 1 ? 'page has' : 'pages have'} no page type yet, so ${out.untyped.pages === 1 ? 'it is' : 'they are'} listed without a judgement (untyped sums them); cvl_page_types sorts them.`,
        noLanding > 0 && `${noLanding} ${noLanding === 1 ? 'visit' : 'visits'} recorded no landing page; they count in untyped and are on no page.`,
        note,
      ),
    };
  },
};

// ── cvl_traffic_breakdown ─────────────────────────────────────────────────────

export const trafficBreakdownTool: McpTool = {
  ...spec('cvl_traffic_breakdown'),
  async run(ctx, args) {
    const by = (args.by ?? 'source') as TrafficGroup;
    if (!TRAFFIC_GROUPS.includes(by)) {
      throw new ToolFailure(`by must be one of ${TRAFFIC_GROUPS.join(', ')}.`, { code: 'bad_argument', field: 'by', allowed: TRAFFIC_GROUPS });
    }
    const limit = readLimit(args, 25, 100);
    const asked = await askedWindow(args, ctx, JOURNEY_LIMITS.visitDefaultDays);
    const { window, note } = await fitted(ctx, asked, JOURNEY_LIMITS.visitBudget, 'visits', countVisits(ctx));
    const zone = by === 'hour' ? (await ctx.db.query<{ tz: string }>(REPORT_ZONE_SQL, [ctx.workspaceId]))[0]?.tz ?? 'UTC' : null;
    const p = instants(ctx, window);
    const rows = await inTime(window, () => ctx.db.query<{ k: string | null; visits: number; converted: number; new_visits: number; engaged_ms_median: number | null }>(
      trafficSql(by), zone === null ? p : [...p, zone]));
    const total = rows.find((r) => r.k === null);
    const groups = rows.filter((r) => r.k !== null).map((r) => ({
      k: String(r.k), visits: num(r.visits), converted: num(r.converted), new_visits: num(r.new_visits),
      engaged_ms_median: r.engaged_ms_median === null ? null : Number(r.engaged_ms_median),
    }));
    const shaped = trafficRows(groups, by, limit);
    const visits = num(total?.visits);
    return {
      evidence: 'measured' as const,
      window,
      by,
      ...(zone !== null ? { hour_time_zone: zone } : {}),
      totals: {
        visits,
        converted: num(total?.converted),
        rate: shareOf(num(total?.converted), visits),
        new_share: shareOf(num(total?.new_visits), visits),
        engaged_ms_median: meetsFloor(visits) && total?.engaged_ms_median != null ? Math.round(Number(total.engaged_ms_median)) : null,
      },
      rows: by === 'source' ? shaped.rows.map((r) => ({ ...r, label: sourceLabel(String(r.key)) })) : shaped.rows,
      other: shaped.other,
      rates: `rate is converted ÷ visits; new_share is the visits from someone on their first visit to the site ÷ visits; engaged_ms_median is over the visits with any engaged time. Each is null under ${MIN_SAMPLE} visits.`,
      ...joinNotes(visits === 0 && 'No visits reached us in this window: not measured.', note),
    };
  },
};

// ── cvl_checkout_values ───────────────────────────────────────────────────────

const CHECKOUT_KEYS = ['checkout_start', 'payment_info', 'purchase'];

export const checkoutValuesTool: McpTool = {
  ...spec('cvl_checkout_values'),
  async run(ctx, args) {
    const width = args.bucket === undefined || args.bucket === null ? null : wholeArg(args, 'bucket', 25, 1, 1_000_000);
    const asked = await askedWindow(args, ctx, JOURNEY_LIMITS.eventDefaultDays);
    const { window, note } = await fitted(ctx, asked, JOURNEY_LIMITS.eventBudget, 'checkout events', countEvents(ctx, CHECKOUT_KEYS));
    const rows = await inTime(window, () => ctx.db.query<{ currency: string | null; value: number | null; paid: boolean; ordered: boolean; visits: number }>(
      CHECKOUT_VALUES_SQL, instants(ctx, window)));
    const currencies = bucketCheckouts(rows.map((r) => ({
      currency: r.currency, value: r.value === null ? null : Number(r.value), paid: Boolean(r.paid), ordered: Boolean(r.ordered), visits: num(r.visits),
    })), width);
    const checkouts = currencies.reduce((s, c) => s + c.checkouts, 0);
    const valued = currencies.reduce((s, c) => s + c.checkouts - c.without_value, 0);
    return {
      evidence: 'measured' as const,
      window,
      attribution: 'visits that started a checkout in the window, by the cart value of the last checkout start of the visit; paid and orders are the same visits that then submitted payment or ordered. An order the shop sent with no visit is not in these counts.',
      checkouts,
      currencies,
      rates: `payment_rate = paid ÷ checkouts and order_rate = orders ÷ checkouts in the bucket, null under ${MIN_SAMPLE} checkouts.`,
      ...joinNotes(
        checkouts === 0 && 'No checkout starts reached us in this window, so cart values are not measured, not zero. A shop’s pixel sends checkout_start (a Shopify shop does); a site that sends none has nothing to read here.',
        checkouts > 0 && valued === 0 && 'Every checkout start in this window arrived without a cart value, so none could be put in a bucket: not measured.',
        note,
      ),
    };
  },
};

// ── cvl_site_search ───────────────────────────────────────────────────────────

interface SearchBlob {
  terms: Array<{ term: string; visits: number; searches: number; visitors: number; opened_product: number; converted: number }>;
  search_visits: number; searches: number; terms_total: number; terms_below_floor: number;
}

export const siteSearchTool: McpTool = {
  ...spec('cvl_site_search'),
  async run(ctx, args) {
    const limit = readLimit(args, 25, 100);
    const floor = JOURNEY_LIMITS.searchFloor;
    const asked = await askedWindow(args, ctx, JOURNEY_LIMITS.eventDefaultDays);
    const { window, note } = await fitted(ctx, asked, JOURNEY_LIMITS.eventBudget, 'site searches', countEvents(ctx, ['site_search']));
    const [row] = await inTime(window, () => ctx.db.query<{ blob: SearchBlob }>(SITE_SEARCH_SQL, [...instants(ctx, window), floor]));
    const blob: SearchBlob = row?.blob ?? { terms: [], search_visits: 0, searches: 0, terms_total: 0, terms_below_floor: 0 };
    // The floor is the statement's; it is checked again here, and no term shaped like personal details is shown.
    const shown: SearchBlob['terms'] = [];
    const seen = new Set<string>();
    let held = 0;
    for (const t of blob.terms) {
      if (num(t.visitors) < floor) continue;
      const term = shownTerm(String(t.term));
      if (term === null) { held += 1; continue; }
      if (seen.has(term)) continue;
      seen.add(term);
      shown.push({ ...t, term });
    }
    return {
      evidence: 'measured' as const,
      window,
      attribution: 'site searches (the site_search event) in the window. opened_product: the visit opened a product page, before or after the search (a /products/ address, or a page typed product); converted: the visit bought or got in touch.',
      floor,
      totals: {
        search_visits: num(blob.search_visits),
        searches: num(blob.searches),
        terms: num(blob.terms_total),
        terms_shown: shown.length,
        terms_below_floor: num(blob.terms_below_floor),
        terms_held_for_privacy: held,
      },
      terms: shown.slice(0, limit).map((t) => ({
        term: t.term, visits: num(t.visits), searches: num(t.searches), visitors: num(t.visitors), opened_product: num(t.opened_product),
        opened_product_share: shareOf(num(t.opened_product), num(t.visits)), converted: num(t.converted),
      })),
      rates: `opened_product_share = opened_product ÷ visits, null under ${MIN_SAMPLE} visits.`,
      ...joinNotes(
        num(blob.searches) === 0 && 'No site searches reached us in this window, so search terms are not measured, not zero. The tag sends site_search when the site’s own search runs; a site whose search sends none has nothing to read here.',
        num(blob.searches) > 0 && shown.length === 0 && `No term was searched by ${floor} or more different visitors in this window, or each such term looked like personal details, so none is shown; totals still counts every search.`,
        blob.terms.length >= SEARCH_ROWS && `Only the ${SEARCH_ROWS} most-searched terms were looked at, so terms_shown and terms_held_for_privacy count those.`,
        note,
      ),
    };
  },
};

// ── cvl_checkout_health ───────────────────────────────────────────────────────

interface PressRow { presses: number; unanswered: number; press_visits: number; press_visits_no_add: number; add_events: number; ms: number[] | null }
interface ButtonRow { button: string; path: string; presses: number; unanswered: number; named: number }
/** The most button groups an answer lists, most pressed first; by_button_more counts the rest. */
export const BUTTONS_SHOWN = 25;
interface PayBlob {
  buckets: Array<{ submissions: number; visits: number; orders: number }>;
  paid_visits: number; paid_no_order: number; paid_no_order_ordered_elsewhere: number; order_visits: number; orders_without_payment_step: number;
}

export const checkoutHealthTool: McpTool = {
  ...spec('cvl_checkout_health'),
  async run(ctx, args) {
    const asked = await askedWindow(args, ctx, JOURNEY_LIMITS.eventDefaultDays);
    const { window, note } = await fitted(ctx, asked, JOURNEY_LIMITS.eventBudget, 'cart and payment events',
      countEvents(ctx, ['cart_button', 'add_to_cart', 'payment_info', 'purchase']));
    const p = instants(ctx, window);
    const [[press], [pay], buttonRows, typeOf] = await inTime(window, () => Promise.all([
      ctx.db.query<PressRow>(PRESS_SQL, p),
      ctx.db.query<{ blob: PayBlob }>(PAYMENT_SQL, p),
      ctx.db.query<ButtonRow>(PRESS_BUTTONS_SQL, p),
      pageTypeLookup(ctx),
    ]));
    // CVL-519 S2: one group per button and the type of page it was pressed on (the site's own page types).
    const groups = new Map<string, { button: string; page_type: string | null; presses: number; unanswered: number; named: number }>();
    for (const r of buttonRows) {
      const page_type = typeOf(r.path)?.type ?? null;
      // Any site key can send a `button`: cleaned exactly as the tag cleans it before it is grouped or shown (#1728).
      const button = buttonLabel(r.button);
      const key = JSON.stringify([button, page_type]);
      const g = groups.get(key) ?? groups.set(key, { button, page_type, presses: 0, unanswered: 0, named: 0 }).get(key)!;
      g.presses += num(r.presses);
      g.unanswered += num(r.unanswered);
      g.named += num(r.named);
    }
    const ranked = [...groups.values()].sort((a, b) => b.presses - a.presses || a.button.localeCompare(b.button));
    const byButton = ranked.slice(0, BUTTONS_SHOWN)
      .map((g) => ({ button: g.button, page_type: g.page_type, presses: g.presses, unanswered: g.unanswered, unanswered_share: shareOf(g.unanswered, g.presses), named: g.named }));
    const presses = num(press?.presses);
    const unanswered = num(press?.unanswered);
    const answered = presses - unanswered;
    const ms = press?.ms ?? null;
    const b = pay?.blob ?? { buckets: [], paid_visits: 0, paid_no_order: 0, paid_no_order_ordered_elsewhere: 0, order_visits: 0, orders_without_payment_step: 0 };
    const addEvents = num(press?.add_events);
    const paidVisits = num(b.paid_visits);
    const orderVisits = num(b.order_visits);
    return {
      evidence: 'measured' as const,
      window,
      // With no press recorded, whether presses were answered is not measured: null, never a 0 that reads as no gap.
      add_to_cart: {
        presses,
        answered: presses === 0 ? null : answered,
        unanswered: presses === 0 ? null : unanswered,
        unanswered_share: shareOf(unanswered, presses),
        press_visits: num(press?.press_visits),
        press_visits_no_add: presses === 0 ? null : num(press?.press_visits_no_add),
        add_events: addEvents,
        answer_ms: meetsFloor(answered) && Array.isArray(ms) && ms.length === 3
          ? { median: Math.round(Number(ms[0])), p75: Math.round(Number(ms[1])), p90: Math.round(Number(ms[2])) } : null,
        by_button: byButton,
        by_button_more: Math.max(0, ranked.length - BUTTONS_SHOWN),
      },
      payment: {
        by_submissions: b.buckets.map((x) => ({
          submissions: num(x.submissions) >= PAY_TOP ? `${PAY_TOP}+` : String(num(x.submissions)),
          visits: num(x.visits), orders: num(x.orders), order_rate: shareOf(num(x.orders), num(x.visits)),
        })),
        // With no payment submission recorded, the payment step is not measured: these are null, not 0 (and not
        // "every order skipped it").
        paid_visits: paidVisits,
        paid_no_order: paidVisits === 0 ? null : num(b.paid_no_order),
        paid_no_order_ordered_elsewhere: paidVisits === 0 ? null : num(b.paid_no_order_ordered_elsewhere),
        order_visits: orderVisits,
        orders_without_payment_step: paidVisits === 0 ? null : num(b.orders_without_payment_step),
      },
      rates: `A press is answered by an add_to_cart of the same visit from ${PRESS_BEFORE_S} seconds before it to ${PRESS_AFTER_S} seconds after; answer_ms is null under ${MIN_SAMPLE} answered presses. unanswered_share and order_rate are null under ${MIN_SAMPLE}.`,
      ...joinNotes(
        presses === 0 && addEvents === 0 && 'No add-to-cart presses or add_to_cart events reached us in this window: add to cart is not measured.',
        presses === 0 && addEvents > 0 && 'add_to_cart events arrived but no add-to-cart button presses (the tag records one when an add-to-cart form is sent to /cart/add), so press-to-cart times and unanswered presses are not measured.',
        answered > 0 && !meetsFloor(answered) && `answer_ms is withheld: ${answered} answered presses, under the ${MIN_SAMPLE} a percentile needs.`,
        paidVisits === 0 && orderVisits === 0 && 'No payment submissions or orders reached us in this window: the payment step is not measured.',
        paidVisits === 0 && orderVisits > 0 && 'Orders arrived but no payment submissions (payment_info), so the payment step itself is not measured.',
        note,
      ),
    };
  },
};

/** In the published order (catalogue.ts appends them). */
export const SHOP_JOURNEY_TOOLS: readonly McpTool[] = [pageBaselinesTool, checkoutValuesTool, trafficBreakdownTool, siteSearchTool, checkoutHealthTool];
