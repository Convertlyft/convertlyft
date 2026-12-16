// Which three metrics sit in Home's tiles (Edit tiles, touch-ups 2026-10-12),
// decided without a DOM. The list is every metric homeMetrics.js already
// computes for the site; nothing here measures anything.

import { METRICS, metricFor, notSetUpReason, resultNotSetUp } from './homeMetrics';

// CVL-388 S10 (owner grill Q19): the same four slots on every site; the pencil swaps any of them.
export const DEFAULT_TILES = ['sessions', 'conversions', 'resultRate', 'google'];

// The order the dialog lists them in.
const ORDER = [
  'sessions', 'conversions', 'resultRate', 'google', 'paid', 'orders', 'direct',
  'organic', 'social', 'aiAssistants', 'referral', 'email', 'campaign',
  'sourceUnrecorded', 'other',
  'phone', 'desktop', 'deviceUnrecorded',
  'events',
];

// Keys a person may have saved before the device tiles changed (2026-10-13):
// Mobile became Phones & tablets, Other devices became Device not recorded. A
// saved choice moves to its new metric rather than falling back to the default.
const RENAMED = { mobile: 'phone', deviceOther: 'deviceUnrecorded' };

/** A saved choice is trusted only as four different metrics Home knows; anything else (an old three-tile choice too) is the default. */
export function resolveTiles(saved) {
  const keys = Array.isArray(saved) ? saved.map((k) => (typeof k === 'string' && Object.hasOwn(RENAMED, k) ? RENAMED[k] : k)) : null;
  const ok = keys !== null && keys.length === DEFAULT_TILES.length
    && keys.every((k) => typeof k === 'string' && Object.hasOwn(METRICS, k))
    && new Set(keys).size === keys.length;
  return ok ? keys : [...DEFAULT_TILES];
}

const cant = (reason) => `We can’t measure this yet — ${reason}.`;

// CVL-921 S4: the result and its rate on a site that is not a shop, while no result has ever arrived (homeMetrics.js
// resultNotSetUp): "not set up", never a zero.
const RESULT_TILES = ['conversions', 'resultRate'];
const notSetUp = (period, key, siteType) => RESULT_TILES.includes(key) && resultNotSetUp(period, siteType);

/** Why a metric cannot be shown for this period, or null when it can. */
function missing(period, key, siteType = null) {
  if (notSetUp(period, key, siteType)) return notSetUpReason(siteType);
  if (key === 'orders') {
    if (period?.purchase == null) return cant('this page didn’t say whether purchases are tracked');
    if (period.purchase.mapped !== true || typeof period.purchase.orders !== 'number') return cant('purchase tracking isn’t set up on this site');
    return null;
  }
  const series = METRICS[key].series;
  if (Array.isArray(period?.daily?.[series])) return null;
  // #977 PRE-PASS: From Google is missing when our own server is older than this page, not because of the site.
  return key === 'google' ? cant('our server doesn’t count Google visits on their own yet') : cant('this site sent no day-by-day figures for it');
}

// CVL-572 place 1: Orders is a shop's tile. Every site has the purchase stage, so on a site of another stored type it
// counted sign-ups or enquiries as orders. A site whose type is not known yet keeps it, as before.
const notAShop = (siteType) => Boolean(siteType) && siteType !== 'shop';

/** The tiles shown: a saved Orders tile on a site that is not a shop gives its slot to the first default not shown. */
/** @param {string[]} tiles @param {string | null} [siteType] */
export function shownTiles(tiles, siteType = null) {
  if (!notAShop(siteType) || !tiles.includes('orders')) return tiles;
  const spare = DEFAULT_TILES.find((k) => !tiles.includes(k));
  return tiles.map((k) => (k === 'orders' ? spare : k));
}

/** Every metric Home can show, with whether this site can measure it and, if not, why not. */
/** @param {any} period @param {string | null} [siteType] */
export function tileOptions(period, siteType = null) {
  return ORDER.filter((key) => key !== 'orders' || !notAShop(siteType)).map((key) => {
    const reason = missing(period, key, siteType);
    // `short`: what the tile says in place of its figure (MetricCard.jsx Tile).
    return { key, label: metricFor(key, siteType).label, available: reason === null, reason, short: reason === null ? null : notSetUp(period, key, siteType) ? 'Not set up yet' : 'Not measured yet' };
  });
}

/** The options for one slot: a metric in another slot, or one we cannot measure, is disabled with its words. */
/**
 * @param {{ key: string, available: boolean, reason: string | null }[]} options
 * @param {string[]} slots
 * @param {number} slot
 */
export function slotOptions(options, slots, slot) {
  return options.map((o) => {
    const at = slots.findIndex((k, i) => k === o.key && i !== slot);
    if (!o.available) return { ...o, disabled: true, why: o.reason };
    if (at !== -1) return { ...o, disabled: true, why: `Already in tile ${at + 1}` };
    return { ...o, disabled: false, why: null };
  });
}
