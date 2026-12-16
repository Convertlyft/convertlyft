/**
 * CVL-156 S10a — pointer heatmap capture.
 *
 * A SEPARATE artifact, fetched only when the workspace has the lane on. That is
 * the acceptance criterion ("a workspace with heatmap off ships no
 * pointer-capture code to the page"), and it is also what keeps the main tag
 * under its 15 KB ceiling: the tag pays for a gate and a dynamic import, not
 * for this file.
 *
 * What leaves the page: pointer coordinates as viewport percentages, the
 * viewport's own size, the device class, and the STRUCTURAL identity of the
 * element under the pointer. Never its text, never an input value, never
 * anything beyond the page path. `serializeStructural` below has no branch that
 * can read textContent, and that is deliberate rather than incidental — the
 * main tracker's serializer does capture text for click targets, so reusing it
 * here would have quietly widened what this lane sends.
 *
 * Batched, and exempt from the tracker's per-event beacon rule: a pointer
 * sampler at one beacon per sample would be a denial of service against our own
 * ingest. Flush triggers match the replay lane — idle timeout, buffer
 * threshold, and pagehide via sendBeacon.
 */

import { spot } from './el-hash';
import { offLimits, scrubText, textMayShip, textOffLimits } from './replay-serialize';

/**
 * F10 (SPEED-SCALE-BUILD): the page key, exactly as the main tag keys a visit (tracker.ts here()):
 * the path plus a hash-router route (#/...), never its query or a plain #anchor. Keyed on the
 * pathname alone, every route of a hash-routed app landed on one page.
 */
export function routePath(): string {
  const h = location.hash;
  return location.pathname + (h.indexOf('#/') === 0 ? h.split('?')[0]! : '');
}

interface Point {
  session_id: string;
  path: string;
  x_pct: number;
  y_pct: number;
  /** Position on the FULL page: (clientY + scrollY) / document height. The
   *  viewport pair above can't say where on the page a sample landed once the
   *  visitor scrolls; this can, and the overlay draws on a full-page capture. */
  page_y_pct: number;
  /** Document scrollHeight at sample time — the denominator, kept for scaling.
   *  It is what lets the reader rescale a row that predates `y_abs`. */
  doc_h: number;
  /**
   * Absolute page pixels down from the document top.
   *
   * `page_y_pct` divides by the page height AT SAMPLE TIME, and that height
   * grows while a page settles — images lazy-load, a carousel sizes itself.
   * Two samples at the same physical spot then carry different percentages,
   * and nothing downstream can tell them apart. This has no denominator.
   */
  y_abs: number;
  /** Horizontal position against clientWidth, which excludes the scrollbar
   *  that `innerWidth` (and therefore `x_pct`) counts. */
  x_pct_doc: number;
  /** True when the element rides with the viewport — sticky headers and the
   *  like, which otherwise smear a stripe down the whole map. */
  target_fixed: boolean;
  viewport_w: number;
  viewport_h: number;
  device: 'desktop' | 'mobile';
  element_chain: string | null;
  /** The words on the element, page copy only — never a typed value. */
  element_text: string | null;
  occurred_at: string;
}

export interface HeatmapConfig {
  endpoint: string;
  workspaceKey: string;
  sessionId: () => string;
  /** Fraction of visitors captured, 0..1. */
  sampleRate: number;
  /** Stable per-visitor value, so sampling is sticky rather than per-page. */
  visitorId: string;
  /** BUG-20: mask_paths reaches this lane too. Identity when absent. */
  maskPath?: (p: string) => string;
  /** CVL-462 D31: Pages to skip reaches this lane too: no point from a skipped page. */
  skip?: (p: string) => boolean;
  /** CVL-499 S3: gzip the batches sent while the page is open (the server reads either, #1871). */
  gzip?: boolean;
}

/**
 * Buffer threshold and idle flush — the replay lane's triggers.
 *
 * The two are meant to cover different situations, and getting that wrong made
 * one of them dead code. The idle timer is an INACTIVITY timer: it restarts on
 * every point and fires only once movement has actually stopped. Set once on
 * the first point instead, it was a max-latency timer that always won — at a
 * 200ms sample floor it fired with ~25 points buffered, so a 50-point threshold
 * could never be reached and the "buffer-size threshold" trigger the PRD names
 * did not exist. Found by driving the built bundle.
 */
const BUFFER_FLUSH_AT = 50;
const IDLE_FLUSH_MS = 5_000;
/** Pointer samples per second. Anything finer is noise at overlay resolution. */
const SAMPLE_EVERY_MS = 200;
/** Client-side companion to the server cap; stops sampling rather than sending. */
const MAX_POINTS_PER_SESSION = 2_000;

/**
 * Sticky per-visitor sampling: hash the visitor id and compare against the
 * rate, so a sampled visitor stays sampled across their whole session and an
 * unsampled one never starts mid-way. A per-page coin flip would produce
 * half-recorded sessions that look like capture failures.
 */
export function sampled(visitorId: string, rate: number): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  let h = 2166136261;
  for (let i = 0; i < visitorId.length; i++) {
    h ^= visitorId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000 < rate;
}

/**
 * The words on the element the pointer was over.
 *
 * OWNER DECISION, 2026-08-23, reversing the previous rule. This lane used to
 * capture structure only, so an insight could say `button.btn-primary` and
 * nothing more useful. It can now say "Add to cart", which is the difference
 * between a finding an owner can act on and a CSS selector.
 *
 * The boundary that did NOT move, and does not move: text a person TYPED is
 * never captured. `input`, `textarea` and `select` return null, and so does
 * anything inside one — an `<option>`'s text is a value somebody chose. So
 * does anything inside a `data-cvl-no-capture` subtree. What is left is page
 * copy the site published: a button's label, a heading, a price.
 */
const TEXT_MAX = 80;

export function elementText(el: Element | null): string | null {
  if (!el || typeof (el as Partial<Element>).tagName !== 'string') return null;
  let raw = '';
  // CVL-400 row 4: the label is built from the text nodes replay's own rule
  // (textMayShip) lets ship, skipping off-limits subtrees — one masked span or
  // nested field no longer blanks body, main and every wrapper. The TARGET
  // itself being a field, no-capture, editable or masked still names nothing.
  // Review 3: visual mode's text rule, no script/style/noscript/template text —
  // and a budget: stop once the visible length passes the cap or after 2,000
  // nodes, so a hover over <body> on a huge page is cheap. Review 4: scrubText
  // runs on the JOINED label, so <span>jane</span>@<span>x.com</span> is caught.
  // Review 5: a node budget that trips with text still unread cuts the label back to its last space
  // BEFORE scrubText, so a half-read "jane@" (the x.com unread) never ships.
  // Review 6: the TEXT_MAX stop tripping with text unread cuts back the same way.
  let seen = 0;
  let vis = 0;
  let cut = false;
  const walk = (n: Node): void => {
    const k = n.childNodes;
    for (let i = 0; i < k.length; i++) {
      if (cut || vis > TEXT_MAX) return void (cut = true);
      if (++seen > 2000) return void (cut = true);
      const c = k[i]!;
      if (c.nodeType === 3) {
        if (textMayShip(c as Text, true)) {
          // #1473 review: one huge text node is cut BEFORE scrubText (TEXT_MAX is only checked after
          // appending), and the walk stops there, so the half-read word is cut back like any other.
          const t = c.nodeValue!.slice(0, 1000);
          if (t.length > 999) cut = true;
          raw += t;
          vis += t.replace(/\s+/g, ' ').trim().length;
        }
      } else if (!/^((no)?script|style|template)$/i.test(c.nodeName) && !offLimits(c)) walk(c);
    }
  };
  try {
    // BUG-19 / BUG-23 / CVL-400 TRK-023: the same rule as replay — see textOffLimits.
    if (typeof el.closest !== 'function' || textOffLimits(el)) return null;
    walk(el);
  } catch {
    // A target we cannot ask about is a target we do not read.
    return null;
  }
  if (cut) raw = raw.replace(/\S*$/, '');
  const text = scrubText(raw.replace(/\s+/g, ' ')).trim();
  return text ? text.slice(0, TEXT_MAX) : null;
}

/**
 * Whether this element rides with the viewport instead of with the page.
 *
 * A sticky header is at the same SCREEN position at every scroll offset and at
 * a different PAGE position each time, so its samples smear a vertical stripe
 * down the whole map and inflate every below-the-fold figure. Recording the
 * fact lets the reader leave those points out of both halves of that stat
 * rather than guessing at them later.
 */
export function isFixed(
  el: Element | null,
  styler: (e: Element) => { position?: string } = (e) => getComputedStyle(e),
): boolean {
  let node: Element | null = el;
  for (let i = 0; node && i < 12; i++) {
    try {
      const pos = styler(node).position;
      if (pos === 'fixed' || pos === 'sticky') return true;
    } catch {
      return false;
    }
    node = node.parentElement;
  }
  return false;
}

/** Structural identity only — the text lives in `elementText` beside it. */
export function serializeStructural(el: Element | null): string | null {
  // A pointermove's target is not always an Element: moving over the gaps
  // between nodes, or a synthetic event dispatched at window, hands us
  // something with no tagName. Reading it threw INSIDE the listener, which on
  // a real page means every subsequent move is lost too. Found by driving the
  // built bundle rather than by reading it.
  if (!el || typeof (el as Partial<Element>).tagName !== 'string') return null;
  const parts: string[] = [];
  let node: Element | null = el;
  for (let i = 0; node && i < 3; i++) {
    const tag = node.tagName.toLowerCase();
    const id = node.id ? `#${node.id}` : '';
    const cls = (node.getAttribute('class') || '').trim().split(/\s+/)[0];
    parts.push(tag + id + (cls ? `.${cls}` : ''));
    node = node.parentElement;
  }
  return parts.join('<');
}

export function startHeatmap(cfg: HeatmapConfig): () => void {
  if (!sampled(cfg.visitorId, cfg.sampleRate)) return () => {};

  let buffer: Point[] = [];
  let total = 0;
  let lastAt = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  // CVL-499 S3: batches still being gzipped. A page that closes first sends them plain with its beacon; a batch is
  // sent by whichever takes it out of the set first, so never twice.
  const zipping = new Set<string>();

  // BUG-36: width only — min(w,h) tagged every short desktop window (1366×768
  // maximized ≈ 650px innerHeight) as mobile; the UA test already covers
  // landscape phones.
  const device = (): 'desktop' | 'mobile' =>
    innerWidth < 768 || /Mobi|Android/i.test(navigator.userAgent)
      ? 'mobile'
      : 'desktop';

  function flush(beacon = false): void {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (beacon) {
      zipping.forEach((b) => sendPlain(b, true));
      zipping.clear();
    }
    if (buffer.length === 0) return;
    // QA-105: the rate this visitor was sampled at, so the site's day records it and the map can say so.
    const body = JSON.stringify({ workspace_key: cfg.workspaceKey, sample_rate: cfg.sampleRate, points: buffer });
    buffer = [];
    if (!beacon && cfg.gzip) {
      // CVL-499 S3: ~89% fewer bytes (prod 2026-10-31). A gzip Blob has no type, so no header and no preflight. A
      // compression that fails, or a browser without CompressionStream or Blob streams (it throws here), sends plain.
      const send = (zipped?: Blob): void => { if (zipping.delete(body)) post(zipped || body); };
      zipping.add(body);
      try {
        new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'))).blob().then(send, () => send());
      } catch {
        send();
      }
      return;
    }
    sendPlain(body, beacon);
  }

  /** One POST to the lane; `keepalive` only for the unload fallback (BUG-35). */
  function post(body: string | Blob, keepalive?: boolean): void {
    void fetch(cfg.endpoint, { method: 'POST', body, keepalive }).catch(() => {});
  }

  function sendPlain(body: string, beacon: boolean): void {
    try {
      // BUG-35: both quota fixes the replay lane already carries. The beacon's
      // boolean is checked (a quota-refused unload beacon fell into the void
      // with the buffer already cleared), and the alive path drops keepalive —
      // keepalive draws on the same 64KB page-wide quota the tracker's own
      // sends are spending.
      if (beacon && typeof navigator.sendBeacon === 'function') {
        if (!navigator.sendBeacon(cfg.endpoint, new Blob([body], { type: 'text/plain' }))) post(body, true);
      } else {
        post(body);
      }
    } catch {
      /* a dropped heatmap batch must never break the host page */
    }
  }

  function onMove(e: PointerEvent | MouseEvent): void {
    if (stopped || cfg.skip?.(location.pathname)) return;
    const now = Date.now();
    if (now - lastAt < SAMPLE_EVERY_MS) return;
    lastAt = now;
    // The client-side half of the cap. Stopping the SAMPLER (not just the send)
    // is the point: past the cap this visitor costs the page nothing at all.
    if (total >= MAX_POINTS_PER_SESSION) {
      stop();
      return;
    }
    total++;
    const w = innerWidth || 1;
    const h = innerHeight || 1;
    const docH = Math.max(document.documentElement?.scrollHeight || 0, h);
    buffer.push({
      session_id: cfg.sessionId(),
      path: cfg.maskPath ? cfg.maskPath(routePath()) : routePath(), // BUG-20
      x_pct: Math.min(100, Math.max(0, (e.clientX / w) * 100)),
      y_pct: Math.min(100, Math.max(0, (e.clientY / h) * 100)),
      page_y_pct: Math.min(100, Math.max(0, ((e.clientY + (scrollY || 0)) / docH) * 100)),
      doc_h: Math.round(docH),
      // Absolute page pixels — no denominator, so nothing that changes the
      // page's height after the fact can move this point. `page_y_pct` above
      // stays exactly as it was for every row already stored.
      y_abs: Math.round(e.clientY + (scrollY || 0)),
      // Normalised against clientWidth, which EXCLUDES the scrollbar that
      // innerWidth counts — about 15px of desktop drift in `x_pct`.
      x_pct_doc: Math.min(100, Math.max(0, (e.clientX / (document.documentElement?.clientWidth || w)) * 100)),
      target_fixed: isFixed(e.target as Element),
      viewport_w: w,
      viewport_h: h,
      device: device(),
      element_chain: serializeStructural(e.target as Element),
      element_text: elementText(e.target as Element),
      occurred_at: new Date().toISOString(),
    });
    if (buffer.length >= BUFFER_FLUSH_AT) {
      flush();
      return;
    }
    // Restart, don't set-once: this fires when the pointer STOPS, which is the
    // moment a partial buffer is worth sending.
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => flush(), IDLE_FLUSH_MS);
  }

  function onHide(): void {
    flush(true);
  }
  // BUG-40: same reasoning as the replay lane — pagehide never fires on
  // mobile background-kill; hidden is the last reliable signal.
  function onVis(): void {
    if (document.visibilityState === 'hidden') flush(true);
  }

  function stop(): void {
    stopped = true;
    removeEventListener('pointermove', onMove, true);
    removeEventListener('pagehide', onHide, true);
    removeEventListener('visibilitychange', onVis, true);
    flush(true);
  }

  addEventListener('pointermove', onMove, true);
  addEventListener('pagehide', onHide, true);
  addEventListener('visibilitychange', onVis, true);
  return stop;
}

// The main tag loads this artifact with a plain <script> tag and calls in
// through this global. A dynamic import() would cost the tag more bytes and
// assume module support on the host page; a script tag costs less and works
// everywhere the tracker already does.
// CVL-476: on window, not globalThis: an old engine has no globalThis. Behind typeof, so a Node import (the tests'
// pure helpers) registers nothing.
if (typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__cvlHeatmap = startHeatmap;
// F1 (SPEED-SCALE-BUILD): the element key and in-element position each click carries. It lives
// here, not in the main tag: the port is about 1 KB gzipped and the tag had 752 bytes left under
// its 18 KB ceiling. Heatmaps are the reason to send it, and this lane loads only where they are on.
if (typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__cvlSpot = spot;
