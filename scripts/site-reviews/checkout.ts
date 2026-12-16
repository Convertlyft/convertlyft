/**
 * CVL-519 S2 — the way to buy, checked (shops): from the MCP's own cvl_checkout_health and cvl_checkout_values, run
 * in-process in UTC days. What it reports is measured and judged by nothing here: how many Add to cart presses were
 * not followed by an item in the cart (the tool's own rule), and checkouts, orders and the order rate by cart value
 * (the tool's own buckets). No claim of lost sales: where the rate falls is for the reader to look at.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * week), and the tool then names the last days that fit. The review reads those, then the days before them, until the
 * window is covered, and adds the chunks up: every chunk after the first asks for the first one's bucket width, so the
 * buckets line up. A press in the last minute before a chunk's midnight whose add lands after it counts as not
 * followed: a handful at most, at night. A single day with more than one read takes is not measured, and says so;
 * so is a read that fails part-way, rather than the chunks read so far shown as the whole.
 */
import { ToolFailure } from '../../apps/mcp-server/lib/registry';
import { shareOf } from '../../apps/mcp-server/lib/tools/shop-journey-math';
import type { PgDriver } from '../../packages/db/src/driver';
import { REVIEWS } from '../../packages/db/src/owner-words';
import { PAGE_TYPE_LABELS } from '../../packages/db/src/page-types/types';
import { runReadTool } from './tools';

/** S2 slice 1: the button groups a review shows, most presses not followed first. */
export const BUTTONS_IN_REVIEW = 5;
/** The cart-value bands a review shows; the rest join one open band (as the tool's own last band is), so it fits a page. */
export const BANDS_IN_REVIEW = 6;

export interface CheckoutFacts {
  window: { from: string; to: string };
  /** Null when no press of Add to cart was recorded (not measured, never zero). `buttons`: by the button pressed (the
   *  shop's own words) and the kind of page it was on, the tool's by_button. */
  addToCart: { presses: number; unanswered: number; buttons: Array<{ button: string; kind: string; presses: number; unanswered: number }>; more?: true } | null;
  /** The busiest currency's buckets that had checkouts; null when no checkout had a cart value. */
  values: { currency: string | null; buckets: Array<{ from: number; to: number | null; checkouts: number; orders: number; orderRate: number | null }> } | null;
  /** The page says not measured: `busy` when even one day held more cart events than one read takes, `failed` when a
   *  read did not finish (a timeout, an error). Never a part of the days shown as the whole. */
  notMeasured?: 'busy' | 'failed';
}

type ButtonGroup = { button: string; page_type: string | null; presses: number; unanswered: number; unanswered_share: number | null; named: number };
type Health = { window: { from: string; to: string }; add_to_cart: { presses: number; unanswered: number | null; by_button?: ButtonGroup[]; by_button_more?: number } };
type Bucket = { from: number; to: number | null; checkouts: number; orders: number; order_rate: number | null };
type Values = { window: { from: string; to: string }; currencies: Array<{ currency: string | null; width?: number; buckets: Bucket[] }> };

export function checkoutFactsOf(health: Health, values: Values): CheckoutFacts {
  const presses = Number(health.add_to_cart.presses ?? 0);
  const top = values.currencies[0];
  const valued = (top?.buckets ?? []).filter((b) => b.checkouts > 0)
    .map((b) => ({ from: b.from, to: b.to, checkouts: b.checkouts, orders: b.orders, orderRate: b.order_rate }));
  const tail = valued.slice(BANDS_IN_REVIEW - 1);
  const buckets = valued.length <= BANDS_IN_REVIEW ? valued : [...valued.slice(0, BANDS_IN_REVIEW - 1), {
    from: tail[0]!.from, to: null, checkouts: tail.reduce((t, b) => t + b.checkouts, 0), orders: tail.reduce((t, b) => t + b.orders, 0), orderRate: null as number | null,
  }].map((b, i, all) => (i === all.length - 1 ? { ...b, orderRate: shareOf(b.orders, b.checkouts) } : b));
  return {
    window: { from: health.window.from.slice(0, 10), to: health.window.to.slice(0, 10) },
    addToCart: presses > 0 && health.add_to_cart.unanswered !== null ? {
      presses,
      unanswered: health.add_to_cart.unanswered,
      buttons: [...(health.add_to_cart.by_button ?? [])].sort((a, b) => b.unanswered - a.unanswered || b.presses - a.presses)
        .slice(0, BUTTONS_IN_REVIEW).map((g) => ({
          button: g.button || REVIEWS.checkout.noWords,
          kind: g.page_type === null ? REVIEWS.checkout.otherPages : (PAGE_TYPE_LABELS as Record<string, string>)[g.page_type] ?? g.page_type,
          presses: g.presses,
          unanswered: g.unanswered,
        })),
      // A read left its least pressed groups out: the page says so (their presses still count in the totals).
      ...((health.add_to_cart.by_button_more ?? 0) > 0 ? { more: true as const } : {}),
    } : null,
    values: buckets.length ? { currency: top!.currency, buckets } : null,
  };
}

class OneDayTooBig extends Error {}
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** [from, to] read in the chunks the tool says fit, newest first. */
async function inChunks<T>(read: (from: string, to: string) => Promise<T>, from: string, to: string): Promise<T[]> {
  const out: T[] = [];
  for (let end = to; end >= from;) {
    try {
      out.push(await read(from, end));
      break;
    } catch (error) {
      if (!(error instanceof ToolFailure) || error.detail?.code !== 'window_too_large') throw error;
      const fits = error.detail.try as { from: string; to: string } | undefined;
      if (!fits) throw new OneDayTooBig();
      out.push(await read(fits.from, fits.to));
      end = dayBefore(fits.from);
    }
  }
  return out;
}

function addHealth(parts: Health[], window: Health['window']): Health {
  if (parts.length === 1) return parts[0]!;
  const known = parts.map((p) => p.add_to_cart.unanswered).filter((u): u is number => u !== null);
  const groups = new Map<string, ButtonGroup>();
  for (const g of parts.flatMap((p) => p.add_to_cart.by_button ?? [])) {
    const key = JSON.stringify([g.button, g.page_type]);
    const sum = groups.get(key) ?? groups.set(key, { ...g, presses: 0, unanswered: 0, unanswered_share: null, named: 0 }).get(key)!;
    sum.presses += g.presses;
    sum.unanswered += g.unanswered;
    sum.named += g.named;
  }
  return { window, add_to_cart: {
    presses: parts.reduce((t, p) => t + Number(p.add_to_cart.presses ?? 0), 0),
    unanswered: known.length ? known.reduce((t, u) => t + u, 0) : null,
    by_button: [...groups.values()],
    // A chunk that left groups out makes every group's sum a floor: the page says the list is not complete.
    by_button_more: parts.reduce((t, p) => t + (p.add_to_cart.by_button_more ?? 0), 0),
  } };
}

function addValues(parts: Values[], window: Values['window']): Values {
  if (parts.length === 1) return parts[0]!;
  const byCurrency = new Map<string | null, Map<number, Bucket>>();
  for (const part of parts) {
    for (const c of part.currencies) {
      const cells = byCurrency.get(c.currency) ?? byCurrency.set(c.currency, new Map()).get(c.currency)!;
      for (const b of c.buckets) {
        const cell = cells.get(b.from) ?? cells.set(b.from, { from: b.from, to: b.to, checkouts: 0, orders: 0, order_rate: null }).get(b.from)!;
        cell.checkouts += b.checkouts;
        cell.orders += b.orders;
      }
    }
  }
  const currencies = [...byCurrency].map(([currency, cells]) => ({
    currency,
    // The tool's own rate rule on the added counts: null under its sample floor.
    buckets: [...cells.values()].sort((a, b) => a.from - b.from).map((b) => ({ ...b, order_rate: shareOf(b.orders, b.checkouts) })),
  }));
  const total = (c: { buckets: Bucket[] }) => c.buckets.reduce((t, b) => t + b.checkouts, 0);
  return { window, currencies: currencies.sort((a, b) => total(b) - total(a)) };
}

export async function checkoutFacts(db: PgDriver, workspaceId: string, from: string, to: string, run: typeof runReadTool = runReadTool): Promise<CheckoutFacts> {
  const window = { from: `${from}T00:00:00.000Z`, to: `${to}T23:59:59.999Z` };
  try {
    const health = await inChunks((f, t) => run<Health>(db, workspaceId, 'cvl_checkout_health', { from: f, to: t }), from, to);
    let bucket: number | undefined;
    const read = (f: string, t: string) => run<Values>(db, workspaceId, 'cvl_checkout_values', { from: f, to: t, ...(bucket ? { bucket } : {}) });
    const parts = await inChunks(async (f, t) => {
      const fixed = bucket !== undefined;
      const v = await read(f, t);
      bucket ??= v.currencies[0]?.width;
      return { v, f, t, fixed };
    }, from, to);
    // A chunk read before the width was known has each currency at its own width: read it again at the width every
    // other chunk used, so every currency's bands line up, the one shown included (#1728 M1). Only when chunked.
    const values = parts.length === 1 ? [parts[0]!.v]
      : await Promise.all(parts.map(async (p) => (p.fixed || bucket === undefined ? p.v : read(p.f, p.t))));
    return checkoutFactsOf(addHealth(health, window), addValues(values, window));
  } catch (error) {
    if (!(error instanceof OneDayTooBig)) console.error(`[site-reviews] checkout read failed, not measured: ${(error as Error)?.message ?? error}`);
    return { window: { from, to }, addToCart: null, values: null, notMeasured: error instanceof OneDayTooBig ? 'busy' : 'failed' };
  }
}
