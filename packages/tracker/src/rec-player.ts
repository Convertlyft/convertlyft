/*! convertlyft replay player. Includes clarity-visualize and clarity-decode 0.8.71, Copyright (c) Microsoft Corporation, MIT License; modified by Convertlyft. Full notice: packages/tracker/THIRD-PARTY-NOTICES.md */
/**
 * E6 (SPEED-SCALE-BUILD) — the player for /rec.js recordings, running ONLY
 * inside /app/rec-player.html under its own strict CSP. It draws into #stage,
 * a frame sandboxed with `allow-same-origin` and no `allow-scripts`, so a forged
 * recording carrying a script cannot run at all. Built by build-player.mjs with the vendored clarity-visualize and
 * clarity-decode 0.8.71 (pinned with the recorder: recordings are tied to the
 * decoder version).
 *
 * The app talks to it by postMessage only:
 *   in:  { type: 'load', uploads, at }  { type: 'seek', t }  { type: 'play' | 'pause' }
 *        { type: 'speed', speed }  { type: 'skip', on }
 *   out: { type: 'ready', timeline }  { type: 'time', t, playing }  { type: 'failed', error }
 * F3, the click map: in { type: 'heatmap', seq, uploads, path, elements, stopAt?, mode?: 'scroll', reach?, actions? }
 *                    out { type: 'heatmap-ready', seq, found, total, taps, tapsTotal, covered, labels, actions? }  { type: 'scroll-hover', share }
 *   actions (CVL-388): outline the page's ways to act and say each one's clicks: [{ label, clicks }].
 */
// @ts-nocheck — the vendored player keeps its upstream (non-strict) settings.
import { decode } from 'clarity-decode';
import { Visualizer } from '../vendor/clarity-visualize/src/visualizer';
import { EV, buildTimeline, pageOf, skipIdle, type Timeline } from './rec-timeline';
import { assetOriginOk, proxied, type AssetProxy } from './rec-assets';
import { ACTIONS_MAX, ACTION_SELECTOR, actionClicks, actionWords, clickMoment, findEl, firstClick, fitStage, isActionWords, isOverlay, isShown, pickPage, shareAt, tapScore, toActivity, toScrollInfo } from './rec-heat';

interface Page {
  /** The recorded page's address, for resolving its relative asset links (E12). */
  url: string;
  merged: { dom: unknown; events: Array<{ time: number; event: number; data?: Record<string, number> }> };
  /** The page's uploads as decoded, for the click map's html() (F3). */
  decoded: unknown[];
  version: string;
  start: number;
  duration: number;
}

const stage = document.getElementById('stage') as HTMLIFrameElement;
const viz = new Visualizer();
let pages: Page[] = [];
let timeline: Timeline | null = null;
let cur = { page: -1, idx: 0, t: 0 };
let playing = false;
let speed = 1;
let skip = true;
let busy: Promise<void> = Promise.resolve();
/** E12: where the app's asset proxy is and the token for it; null = load assets directly. */
let assets: AssetProxy | null = null;

const post = (msg: Record<string, unknown>): void => parent.postMessage(msg, location.origin);

/** CVL-517: the click map's page fills its box (fitStage); a replay shows the visitor's screen. */
let heat = false;
let recorded = { width: 0, height: 0 };
function fit(width: number, height: number): void {
  if (!width || !height) return;
  recorded = { width, height };
  const f = fitStage(width, height, window.innerWidth, window.innerHeight, heat);
  stage.style.width = `${f.width}px`;
  stage.style.height = `${f.height}px`;
  stage.style.left = `${f.left}px`; // CVL-473: a replay in the middle of its box
  stage.style.top = `${f.top}px`;
  stage.style.transform = `scale(${f.scale})`;
}

function load(uploads: Array<{ e: unknown[] }>): void {
  // One page per recorder start (its session id + page number), in upload order.
  const groups = new Map<string, Array<{ e: unknown[] }>>();
  for (const u of uploads) {
    const key = `${u.e[6]}-${u.e[7]}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(u);
  }
  const inputs = [];
  pages = [];
  for (const group of groups.values()) {
    const decoded = group.map((u) => decode(JSON.stringify(u)));
    const merged = viz.merge(decoded);
    const input = pageOf(decoded, merged.events);
    const url = input.url;
    inputs.push(input);
    pages.push({ url, merged, decoded, version: decoded[0].envelope.version, start: 0, duration: 0 });
  }
  timeline = buildTimeline(inputs);
  timeline.pages.forEach((p, i) => { pages[i].start = p.start; pages[i].duration = p.duration; });
}

async function seek(t: number): Promise<void> {
  if (!timeline || pages.length === 0) return;
  const T = Math.max(0, Math.min(t, timeline.duration));
  let i = pages.findIndex((p) => T >= p.start && T < p.start + p.duration);
  if (i < 0) i = pages.length - 1;
  const page = pages[i];
  if (i !== cur.page || T < cur.t) {
    await viz.setup(stage.contentWindow, {
      version: page.version,
      dom: page.merged.dom,
      pointer: true,
      onresize: fit,
      locale: 'en-us',
      useproxy: assets ? (link: string) => proxied(link, page.url, assets) : undefined,
    });
    cur = { page: i, idx: 0, t: page.start };
  }
  const local = T - page.start;
  const events = page.merged.events;
  let end = cur.idx;
  while (end < events.length && events[end].time <= local) end++;
  if (end > cur.idx) viz.render(events.slice(cur.idx, end));
  cur.idx = end;
  cur.t = T;
}

let lastFrame = 0;
let lastPost = 0;
let looping = false;
function frame(now: number): void {
  // CVL-517: the click map never plays, so its loop stops (it posted the time every 250 ms for nothing); a replay's
  // 'load' starts it again.
  if (heat) { looping = false; lastFrame = 0; return; }
  if (playing && timeline) {
    const dt = lastFrame ? now - lastFrame : 0;
    let t = cur.t + dt * speed;
    if (skip) t = skipIdle(t, timeline.gaps);
    if (t >= timeline.duration) { t = timeline.duration; playing = false; }
    busy = busy.then(() => seek(t)).catch(() => undefined);
  }
  lastFrame = now;
  if (now - lastPost > 250) { lastPost = now; post({ type: 'time', t: cur.t, playing }); }
  requestAnimationFrame(frame);
}

/**
 * F3: rebuild the page from a kept recording (every mutation, so it shows the page as visitors last
 * saw it, or stops when the element `stopAt` appears — a menu shown open), then draw the clicks at
 * each element's box plus their place on it. Covered elements are skipped by the visualizer.
 */
async function heatmap(msg: Record<string, unknown>): Promise<void> {
  playing = false;
  heat = true;
  // CVL-517 review: the map's number for this draw, said back with the report so a late one is never credited to the next.
  const seq = Number(msg.seq) || 0;
  load(Array.isArray(msg.uploads) ? (msg.uploads as Array<{ e: unknown[] }>) : []);
  const page = pickPage(pages, String(msg.path ?? ''));
  if (!page) return post({ type: 'heatmap-ready', seq, found: 0, total: 0 });
  const resize = page.merged.events.find((e) => e.event === EV.Resize);
  const stopAt = typeof msg.stopAt === 'string' ? msg.stopAt : null;
  // F5: an element this recording clicked is shown AS it was clicked: the page replayed up to that
  // click (a CSS menu is open then). Otherwise the page as last seen, or stopped where it appeared.
  const clickedAt = stopAt ? clickMoment(page.merged.events as never, stopAt) : null;
  const upTo = async (t: number): Promise<void> => {
    await viz.setup(stage.contentWindow, {
      version: page.version, dom: page.merged.dom, pointer: false, locale: 'en-us',
      useproxy: assets ? (link: string) => proxied(link, page.url, assets!) : undefined,
    });
    viz.render(page.merged.events.filter((e) => e.time <= t) as never);
  };
  if (clickedAt !== null) await upTo(clickedAt);
  else await viz.html(page.decoded as never, stage.contentWindow, stopAt, assets ? (link: string) => proxied(link, page.url, assets) : undefined, undefined, stopAt ? 1 : 0);
  if (resize?.data) fit(Number(resize.data.width), Number(resize.data.height));
  // QA-118: a phone visit often ends with the menu drawer open (a menu link was its last tap), and that last-seen page
  // hides every other tap under the drawer. The page is drawn as it was just before the visitor's first tap instead.
  // ponytail: one earlier state only (before the first tap); scoring every state would replay the visit many times.
  let cover = stopAt ? null : overlayOn();
  const first = cover ? firstClick(page.merged.events) : null;
  if (first !== null) {
    await upTo(first - 1);
    cover = overlayOn();
  }
  if (msg.mode === 'scroll') {
    // F4: the scroll map — the share of visits that got past each height, the average fold and the
    // 75/50/25% markers drawn by the visualizer; hovering reads the share at that height.
    const doc = stage.contentDocument;
    const pageH = doc ? doc.documentElement.scrollHeight : 0;
    const reach = (msg.reach ?? null) as never;
    const fold = Number((msg.reach as { fold?: number } | null)?.fold) || Number(resize?.data?.height) || 0;
    const points = toScrollInfo(reach, pageH, fold);
    viz.scrollmap(points, fold, true);
    doc?.addEventListener('mousemove', (e) => {
      post({ type: 'scroll-hover', share: shareAt(points, pageH ? ((e.pageY || 0) / pageH) * 100 : 0) });
    });
    return post({ type: 'heatmap-ready', seq, found: 0, total: 0 });
  }
  const activity = toActivity(Array.isArray(msg.elements) ? (msg.elements as never) : []);
  viz.clickmap(activity);
  // F5: each element's words on this snapshot (null = not on it: a closed menu, a changed page).
  const labels: Record<string, string | null> = {};
  for (const a of activity) {
    const found = findEl((h) => viz.get(h), a) as HTMLElement | null;
    // F5: present but not shown (a shut menu's item) reads as not on this snapshot, so the room offers another.
    const view = stage.contentWindow;
    // QA-118: an element under an open drawer is not on this snapshot either (the visualizer draws no dot there).
    const covered = found && cover && !cover.contains(found) && !found.contains(cover);
    const el = found && view && !covered && isShown(found.getBoundingClientRect(), view.getComputedStyle(found)) ? found : null;
    // An element with no words reads '' (the room says "A box with no words"), never its tag name ("div").
    labels[a.hash] = el ? (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 60) : null;
  }
  post({
    type: 'heatmap-ready', seq, ...tapScore(activity, labels), covered: cover !== null, labels,
    ...(msg.actions === true ? { actions: outlineActions(activity) } : {}),
  });
}

/** QA-118: the outermost fixed box covering the page in the stage (an open menu drawer), or null. */
function overlayOn(): HTMLElement | null {
  const doc = stage.contentDocument;
  const view = stage.contentWindow;
  if (!doc?.body || !view) return null;
  for (const el of Array.from(doc.body.querySelectorAll('*')) as HTMLElement[]) {
    const style = view.getComputedStyle(el);
    if (style.position === 'fixed' && isOverlay(el.getBoundingClientRect(), style, view.innerWidth, view.innerHeight)) return el;
  }
  return null;
}

/**
 * CVL-388 (cro.cold-cta's Show me): the to-do is an absence — nothing people follow is a way to act — so
 * the map shows the page's ways to act, outlined, with the clicks each one got (often none).
 */
function outlineActions(activity: Array<{ hash: string; alpha?: string; totalclicks: number }>): Array<{ label: string; clicks: number }> {
  const doc = stage.contentDocument;
  const view = stage.contentWindow;
  if (!doc || !view) return [];
  const all = Array.from(doc.querySelectorAll(ACTION_SELECTOR)) as HTMLElement[];
  const shown = all.filter((el) => isShown(el.getBoundingClientRect(), view.getComputedStyle(el)) && isActionWords(actionWords(el)));
  // The outermost control only: a link wrapping a button is one way to act.
  const actions = shown.filter((el) => !shown.some((o) => o !== el && o.contains(el))).slice(0, ACTIONS_MAX);
  const clicks = actionClicks(actions, activity.map((a) => ({ el: findEl((h) => viz.get(h), a) as HTMLElement | null, clicks: a.totalclicks })), (o, i) => o.contains(i));
  for (const el of actions) {
    el.style.setProperty('outline', '3px dashed #c2410c', 'important');
    el.style.setProperty('outline-offset', '3px', 'important');
  }
  return actions.map((el, i) => ({ label: actionWords(el), clicks: clicks[i]! }));
}

const takeAssets = (msg: Record<string, unknown>): AssetProxy | null =>
  assetOriginOk(msg.assetOrigin) && typeof msg.ws === 'string' && typeof msg.assetToken === 'string'
    ? { origin: msg.assetOrigin, ws: msg.ws, token: msg.assetToken }
    : null;

window.addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const msg = event.data ?? {};
  try {
    if (msg.type === 'heatmap') {
      assets = takeAssets(msg);
      busy = busy.then(() => heatmap(msg)).catch((error) => post({ type: 'failed', error: String(error?.stack ?? error).slice(0, 400) }));
    } else if (msg.type === 'load') {
      heat = false;
      if (!looping) { looping = true; requestAnimationFrame(frame); }
      // E12: only an https origin (or this machine's, a workbench: assetOriginOk) and a well-formed token are taken; anything else loads assets directly.
      assets = takeAssets(msg);
      load(Array.isArray(msg.uploads) ? msg.uploads : []);
      post({ type: 'ready', timeline, counts: pages.map((p) => p.merged.events.reduce((m, e) => ((m[e.event] = (m[e.event] ?? 0) + 1), m), {})) });
      const at = typeof msg.at === 'number' ? msg.at : 0;
      busy = busy.then(() => seek(at)).then(() => { playing = true; }, (error) => post({ type: 'failed', error: String(error?.stack ?? error).slice(0, 400) }));
    } else if (msg.type === 'seek' && typeof msg.t === 'number') {
      busy = busy.then(() => seek(msg.t));
    } else if (msg.type === 'play') {
      if (timeline && cur.t >= timeline.duration) busy = busy.then(() => seek(0));
      playing = true;
    } else if (msg.type === 'pause') {
      playing = false;
    } else if (msg.type === 'speed' && [1, 2, 4, 8].includes(msg.speed)) {
      speed = msg.speed;
    } else if (msg.type === 'skip') {
      skip = msg.on === true;
    }
  } catch (error) {
    post({ type: 'failed', error: String(error?.message ?? error).slice(0, 200) });
  }
});

window.addEventListener('resize', () => fit(recorded.width, recorded.height));
looping = true;
requestAnimationFrame(frame);
post({ type: 'alive' });
void EV;
