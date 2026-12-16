// The Funnels page's reads from the stats server, and the window they read.
// Pure apart from the fetch it is handed, so apps/web/tests/funnels-m34.test.ts
// can hold them without a browser.
//
// Fix batch m3–4 (app audit 2026-09-30, funnels):
//   - The event names come from /funnel-keys, a skip scan over one index. The
//     page used to run the whole /analytics query for them.
//   - Every read takes an AbortSignal. The page calls off the previous count
//     when the range, the steps or the device change, instead of only ignoring
//     its answer while it kept downloading.
//   - A funnel is counted over 90 days at most.

import { SHELL } from '../../../../../packages/db/src/owner-words';
import { MAX_FUNNEL_DAYS } from './funnelLimits';
import { busiestContaining } from './funnelPage';

/** The device buttons: Phones and Computers (CVL-388 S7 owner Q1; S16). A tablet is a phone, so
 *  iPhones filed as tablet until 2026-10-04 are counted with the phones (explore-sql.mjs). */
export const FUNNEL_DEVICES = [
  { value: 'all', label: 'All' },
  { value: 'phones', label: SHELL.phones },
  { value: 'computers', label: SHELL.computers },
];

const OLD_DEVICES = { mobile: 'phones', tablet: 'phones', desktop: 'computers' };
/** The device a link asks for: an old one (&device=mobile) still opens, as Phones. */
export const funnelDevice = (raw) =>
  FUNNEL_DEVICES.some((d) => d.value === raw) ? raw : (OLD_DEVICES[raw] ?? 'all');

/** The steps as /funnel takes them (CVL-889 S5: "Who stopped here?" sends the same). */
export function funnelPayload(steps) {
  // A key is sent only when it filters, so a funnel without a method asks the
  // server exactly what it asked before PT16 (and hits the same cache entry).
  return steps.map((s) => ({
    event: s.event,
    ...(s.path ? { path: s.path } : {}),
    // CVL-821: a section step (the page or a page under it); "address contains" sends no match, as before.
    ...(s.path && s.match === 'section' ? { match: 'section' } : {}),
    ...(s.event === 'contact_click' && s.method ? { method: s.method } : {}),
    // CVL-388 S16: a page group and the extra events, only when the step has them.
    ...(s.event === 'pageview' && s.pageType ? { page_type: s.pageType } : {}),
    ...(Array.isArray(s.or) && s.or.length > 0 ? { or: s.or } : {}),
  }));
}

export function funnelUrl(ws, from, to, steps, device) {
  const dev = device && device !== 'all' ? `&device=${device}` : '';
  return `/funnel?ws=${ws}&from=${from}&to=${to}&steps=${encodeURIComponent(JSON.stringify(funnelPayload(steps)))}${dev}`;
}

export const funnelKeysUrl = (ws, from, to) => `/funnel-keys?ws=${ws}&from=${from}&to=${to}`;

/** The window actually counted, as calendar indices: the range on screen, or
 *  its last MAX_FUNNEL_DAYS days when it is longer. */
export function funnelWindow(start, end) {
  const kept = Math.max(start, end - MAX_FUNNEL_DAYS + 1);
  return { start: kept, end, clamped: kept > start };
}

export const FUNNEL_WINDOW_NOTE =
  `Funnels are counted over ${MAX_FUNNEL_DAYS} days at most, so this shows the last ` +
  `${MAX_FUNNEL_DAYS} days of the range you picked.`;

/**
 * @typedef {(url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean, json: () => Promise<any> }>} FetchLike
 * @typedef {{ fetchImpl?: FetchLike, signal?: AbortSignal }} ReadOptions
 */

/** @type {FetchLike} */
const defaultFetch = (url, init) => fetch(url, init);

/** A read that was called off, as opposed to one that failed. */
export const isAbort = (err) => err?.name === 'AbortError';

/**
 * One count, and the prior window's when `prior` is given. Every request
 * carries `signal`, so calling it off stops the download rather than only the
 * reading of the answer. Throws on a failed count; a failed prior count is
 * simply no comparison.
 * @param {{ ws: string, from: string, to: string, steps: Array<{ event: string, path?: string }>, device?: string, prior?: { from: string, to: string } | null }} args
 * @param {ReadOptions} [opts]
 */
export async function readFunnel({ ws, from, to, steps, device, prior }, { fetchImpl = defaultFetch, signal } = {}) {
  const res = await fetchImpl(funnelUrl(ws, from, to, steps, device), { signal });
  if (!res.ok) throw new Error(String(res.status));
  const body = await res.json();
  let priorSteps = null;
  // CVL-388 S16: a refused count (too big or too slow) is said as it came; the window before is not read.
  if (prior && !body?.refused) {
    const pRes = await fetchImpl(funnelUrl(ws, prior.from, prior.to, steps, device), { signal });
    if (pRes.ok) priorSteps = (await pRes.json()).steps ?? null;
    // CVL-921 S16: a window before that failed (or was refused) to count is said, not silently no comparison: the flag
    // rides on the count's own answer, so the kept count (C27) carries it too.
    if (!Array.isArray(priorSteps)) return { body: { ...body, priorFailed: true }, priorSteps: null };
  }
  return { body, priorSteps };
}

/**
 * The page a filtered step's "Heatmap of the busiest … page" opens (Funnels
 * redesign). Heatmaps selects an exact address, and a filter is part of one,
 * so this reads the heatmap page list — once, when the link is pressed, never
 * on load — and answers the busiest page containing the filter
 * (funnelPage.busiestContaining). The filter itself when that read fails or
 * finds nothing: Heatmaps then shows its picker rather than a wrong page.
 * @param {string} ws
 * @param {string} from
 * @param {string} to
 * @param {string} filter
 * @param {ReadOptions} [opts]
 */
export async function readBusiestPage(ws, from, to, filter, { fetchImpl = defaultFetch, signal } = {}) {
  try {
    const res = await fetchImpl(`/heatmap-pages?ws=${ws}&from=${from}&to=${to}`, { signal });
    if (!res.ok) return filter;
    return busiestContaining((await res.json())?.pages, filter) ?? filter;
  } catch {
    return filter;
  }
}

/**
 * The event names: `keys` sent since the range began (the step menu), and
 * `ever` — every key this site has sent us (what a broken step is measured
 * against). null when the read failed: that is "we do not know", and nothing
 * may be called broken on the strength of it.
 * @param {string} ws
 * @param {string} from
 * @param {string} to
 * @param {ReadOptions} [opts]
 */
export async function readFunnelKeys(ws, from, to, { fetchImpl = defaultFetch, signal } = {}) {
  const res = await fetchImpl(funnelKeysUrl(ws, from, to), { signal });
  if (!res.ok) return null;
  const body = await res.json();
  return Array.isArray(body?.keys) && Array.isArray(body?.ever) ? { keys: body.keys, ever: body.ever } : null;
}
