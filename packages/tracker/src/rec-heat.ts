// F3 (SPEED-SCALE-BUILD) — the click map, drawn by clarity-visualize on a kept recording. Pure, so
// it is tested without the player.
import { CTA_TEXT } from '../../db/src/insight/cta-text';

/** One element of the rollup's read: its key ("alpha.beta" hashes) and [bx, by, clicks] bins in 1/64. */
export interface HeatElement {
  el: string;
  bins: number[][];
}

/** clarity-visualize's ElementData: positions in its 0..32767 units, one entry per point. */
export interface ActivityItem {
  hash: string;
  /** CVL-473: the key's alpha half, tried when the beta hash finds no element (layout.ts get()). */
  alpha: string;
  selector: string;
  totalclicks: number;
  x: number[];
  y: number[];
  clicks: number[];
  points: number;
}

const BIN = 512; // 32768 / 64
const CENTRE = BIN / 2;

/**
 * The rollup's elements as clarity-visualize's activity: each bin at its centre. The beta hash
 * (the second half of the key) is the one the visualizer's layout finds an element by first.
 */
export function toActivity(elements: HeatElement[]): ActivityItem[] {
  return elements
    .filter((e) => typeof e.el === 'string' && e.el.includes('.') && Array.isArray(e.bins))
    .map((e) => {
      const bins = e.bins.filter((b) => Array.isArray(b) && b.length === 3);
      return {
        hash: e.el.split('.')[1]!,
        alpha: e.el.split('.')[0]!,
        selector: '',
        totalclicks: bins.reduce((s, b) => s + Number(b[2]), 0),
        x: bins.map((b) => Number(b[0]) * BIN + CENTRE),
        y: bins.map((b) => Number(b[1]) * BIN + CENTRE),
        clicks: bins.map((b) => Number(b[2])),
        points: bins.length,
      };
    });
}

/** CVL-473: an element of the snapshot by its beta hash, else by its alpha hash; null when neither is on it. */
export function findEl<T>(get: (hash: string) => T | null | undefined, a: { hash: string; alpha?: string }): T | null {
  return get(a.hash) || (a.alpha ? get(a.alpha) : null) || null;
}

/** The page key the tag uses (tracker.ts here()): path plus a #/route. */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + (u.hash.indexOf('#/') === 0 ? u.hash.split('?')[0]! : '');
  } catch {
    return '';
  }
}

/** Of a recording's pages (each with its address), the one showing `path`; else the first. */
export function pickPage<T extends { url: string }>(pages: T[], path: string): T | undefined {
  return pages.find((p) => pageKey(p.url) === path) ?? pages[0];
}

/** The reach read (heatmap-sql.mjs): visits that opened the page, and how many reached each depth. */
export interface Reach {
  opened: number;
  fold?: number | null;
  reached: Array<{ depth: number; visits: number }>;
}

/** clarity-visualize's ScrollMapInfo: a height as a share of the page, and the share of visits past it. */
export interface ScrollPoint {
  scrollReachY: number;
  cumulativeSum: number;
  percUsers: number;
}

/**
 * F4: the reach read as clarity-visualize's scroll map. A reach depth is a share of the SCROLLABLE
 * distance (tracker.ts), so depth d puts the bottom of the screen at vh + d% of (page − vh); the top
 * point is the first screen, which every visit that opened the page saw.
 */
export function toScrollInfo(reach: Reach | null, pageH: number, vh: number): ScrollPoint[] {
  if (!reach || !(reach.opened > 0) || !(pageH > 0)) return [];
  const screen = Math.min(Math.max(vh, 1), pageH);
  const at = (d: number) => Math.min(100, ((screen + (d / 100) * (pageH - screen)) / pageH) * 100);
  return [
    { scrollReachY: at(0), cumulativeSum: reach.opened, percUsers: 100 },
    ...reach.reached.map((r) => ({ scrollReachY: at(r.depth), cumulativeSum: r.visits, percUsers: (r.visits / reach.opened) * 100 })),
  ];
}

/** The share of visits that got at least to `y` (a share of the page, 0..100), for the hover readout. */
export function shareAt(points: ScrollPoint[], y: number): number | null {
  if (points.length === 0) return null;
  if (y <= points[0]!.scrollReachY) return 100;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (y <= b.scrollReachY) {
      const t = b.scrollReachY === a.scrollReachY ? 1 : (y - a.scrollReachY) / (b.scrollReachY - a.scrollReachY);
      return Math.round(a.percUsers + t * (b.percUsers - a.percUsers));
    }
  }
  return Math.round(points[points.length - 1]!.percUsers);
}

/**
 * F5: when this recording first clicked the element (its beta hash), or null. A menu that opens with
 * CSS alone keeps its items on the page, so "when it first appeared" is page load with the menu shut;
 * the moment of the click is the moment it was visibly open.
 */
export function clickMoment(events: Array<{ time: number; event: number; data?: Record<string, unknown> }>, hashBeta: string): number | null {
  const click = events.find((e) => e.event === 9 && e.data?.hashBeta === hashBeta);
  return click ? click.time : null;
}

/** F5: an element counts as on the snapshot only when it has a box and is not hidden (a shut menu's items are neither). */
export function isShown(rect: { width: number; height: number }, style: { display: string; visibility: string }): boolean {
  return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
}

/** QA-118: the share of the screen a fixed box must cover to hide the page (an open menu drawer or a full popup). */
export const OVERLAY_SHARE = 0.5;

/**
 * QA-118: a fixed box covers the page when it is shown, takes taps and covers OVERLAY_SHARE of the screen: an open
 * menu drawer, not a cookie bar or a drawer parked off-screen.
 */
export function isOverlay(
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  style: { display: string; visibility: string; opacity: string; pointerEvents: string },
  vw: number, vh: number,
): boolean {
  if (!vw || !vh || !isShown(rect, style) || style.pointerEvents === 'none' || Number(style.opacity) === 0) return false;
  const w = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
  const h = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
  return w * h >= OVERLAY_SHARE * vw * vh;
}

/** QA-118: when a recording first tapped anything, or null. */
export function firstClick(events: Array<{ time: number; event: number }>): number | null {
  return events.find((e) => e.event === 9)?.time ?? null;
}

/** QA-118: a snapshot's score, weighed by taps: elements on it (labels not null) and the taps they hold. */
export function tapScore(activity: Array<{ hash: string; totalclicks: number }>, labels: Record<string, string | null>) {
  let found = 0;
  let taps = 0;
  let tapsTotal = 0;
  for (const a of activity) {
    tapsTotal += a.totalclicks;
    if (labels[a.hash] !== null && labels[a.hash] !== undefined) { found++; taps += a.totalclicks; }
  }
  return { found, total: activity.length, taps, tapsTotal };
}

/**
 * The ways to act the click map outlines when a to-do says nothing people follow is one (cro.cold-cta).
 * The controls that take people somewhere or send something: buttons, links and submits. Their words
 * must name an action (CTA_TEXT, the rule's own list), so a gallery arrow or a menu link is not one.
 */
export const ACTION_SELECTOR = 'button, a[href], input[type="submit"], input[type="button"], [role="button"]';
export const ACTIONS_MAX = 12;

/** The words a control says: its text, else its label, value or title. */
export function actionWords(el: { innerText?: string; textContent?: string | null; getAttribute(n: string): string | null }): string {
  const raw = el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('value') || el.getAttribute('title') || '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, 60);
}

export const isActionWords = (words: string): boolean => words.length > 0 && CTA_TEXT.test(words);

/**
 * Clicks on each way to act: an activity element counts for the control it is, or sits inside
 * (the icon in a button). Counted once, for the innermost control holding it.
 */
export function actionClicks<E>(actions: E[], activity: Array<{ el: E | null; clicks: number }>, contains: (outer: E, inner: E) => boolean): number[] {
  const out = actions.map(() => 0);
  for (const a of activity) {
    if (!a.el) continue;
    let best = -1;
    actions.forEach((c, i) => {
      if (contains(c, a.el as E) && (best < 0 || contains(actions[best]!, c))) best = i;
    });
    if (best >= 0) out[best] = (out[best] ?? 0) + a.clicks;
  }
  return out;
}

/**
 * CVL-388: how much bigger than its radius a click-map dot draws. k is how far the player shrinks the page on screen
 * (a desktop page on a phone shows at about a quarter), so the dot's core (half the radius) stays at least minDot
 * screen px; a = the dot's share of the busiest spot, so busier spots draw up to half as big again.
 */
export function dotScale(a: number, k: number, radius: number, minDot: number): number {
  const floor = k > 0 ? Math.max(1, minDot / ((radius / 2) * k)) : 1;
  return floor * (1 + Math.min(Math.max(a, 0), 1) / 2);
}

/**
 * CVL-517: the stage's size and scale in a box of boxW x boxH. A replay shows the visitor's screen (width x height)
 * shrunk to fit. The click map fills its box (owner bug: fitted to one screen, half the box stayed blank): the page at
 * its recorded width, shrunk to the box's width, with a screen as tall as the box at that scale.
 * CVL-473: a replay sits in the middle of its box, both ways (a phone visit in a desk box stood at its left edge);
 * left and top are px, exact because the stage's transform-origin is 0 0. The click map stays at 0, 0.
 */
export function fitStage(width: number, height: number, boxW: number, boxH: number, fill: boolean): { width: number; height: number; scale: number; left: number; top: number } {
  if (!fill) {
    const scale = Math.min(1, boxW / width, boxH / height);
    return { width, height, scale, left: Math.max(0, (boxW - width * scale) / 2), top: Math.max(0, (boxH - height * scale) / 2) };
  }
  const scale = Math.min(1, boxW / width);
  return { width, height: boxH / scale, scale, left: 0, top: 0 };
}
