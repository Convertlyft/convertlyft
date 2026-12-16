/**
 * E1 (SPEED-SCALE-BUILD) — the session recorder, as our own fork of Microsoft
 * Clarity's open-source recorder (`clarity-js` 0.8.71, MIT; vendored at
 * `packages/tracker/vendor/clarity-js`, every change marked "Modified by
 * Convertlyft"). Chosen by the E0 bake-off: no uncaught errors, time-sliced
 * snapshots (no long task over 65 ms measured), and its player draws heatmaps
 * from the same element key.
 *
 * Built to `/rec.js` from `rec-entry.js`, which loads the vendored recorder
 * first (it defines `window.__cvlRec`).
 *
 * What the fork changes, in one place each:
 * - names: `window.__cvlRec`, cookies `_cvlr*`, attributes `data-cvl-*`, so a
 *   site that also runs real Clarity keeps both working (types/data.ts);
 * - privacy: page text readable, personal data masked by shape (rec-scrub.ts,
 *   called from core/scrub.ts);
 * - network: sends only to the `upload` address it is started with; the
 *   server can stop it (END) or upgrade it (UPGRADE) and nothing else
 *   (data/upload.ts); it never loads another script (core/dynamic.ts);
 * - guards: errors never reach the page and three stop it (core/measure.ts),
 *   a byte budget per page (data/upload.ts) and a node cap (layout/dom.ts).
 *
 * E3 — WHICH VISITS ARE KEPT. Every visitor of a recording site runs the
 * recorder LEAN: the page is held in memory and nothing is uploaded, so a visit
 * that never matters costs no request and no storage. A visit is KEPT — the
 * held page goes up with everything since, the lead-up included — when it:
 *   - hits a JavaScript error;
 *   - rage-clicks, dead-clicks, dead-swipes or abandons a form (the main tag
 *     calls `window.__cvlRecTrigger`);
 *   - is on a key page (checkout, cart, contact, booking, sign-up);
 *   - or is in the server's sample: kept from its first page (owner 2026-10-20: every visit, on every plan,
 *     at any volume, so the server's rate is 1 and every visit is kept).
 * Once kept, the rest of the session is kept too, page after page.
 */

import { rememberSearch, setPathMask } from './rec-scrub';

export interface RecConfig {
  /** Our ingest address. The only place the recorder ever sends. */
  upload: string;
  /** The tag's session id: a kept session stays kept on its later pages. */
  session?: string;
  /** In the server's sample: kept from the first page (every visit, owner 2026-10-20). */
  sample?: boolean;
  /** BUG-20: the tag's compiled mask_paths rewrite — a masked route is recorded as its pattern. */
  maskPath?: (p: string) => string;
  /** CVL-462 D31: the tag's compiled Pages to skip test (a pathname in, skipped or not). */
  skip?: (p: string) => boolean;
  /**
   * CVL-388: started before the server's answer (lanes.ts). With `sample` (the hint said this site records and the
   * site's own rate takes this visitor) it is kept and uploads AT ONCE, with `m=all` on its address so /api/replay/rec
   * ENDs a paused site or a visitor outside the server's sample. Otherwise the page is held in memory and nothing is
   * sent until the answer: 'keep' = in the sample, 'lean' = recording but not sampled (kept only by a trigger or a key
   * page, as before), 'off' = not recorded: stop.
   */
  decision?: Promise<RecDecision>;
}

export type RecDecision = 'keep' | 'lean' | 'off';

type RecGlobal = ((method: string, ...args: unknown[]) => void) | undefined;
const rec = (): RecGlobal => (window as unknown as { __cvlRec: RecGlobal }).__cvlRec;

/** Pages whose visits are always worth watching. */
export const KEY_PAGE = /(checkout|cart|basket|bag|contact|book|booking|appointment|sign-?up|register|join)/i;
const KEPT_KEY = 'cvl_rec_kept';

function keptSession(session: string | undefined): boolean {
  try {
    return !!session && sessionStorage.getItem(KEPT_KEY) === session;
  } catch {
    return false;
  }
}

/** Start recording this page. Never throws into the page. */
export function startRecording(cfg: RecConfig): void {
  try {
    // CVL-476 slice 2: an engine with no globalThis (an old one claiming a modern browser, a bot: engine_mismatch) is not
    // recorded. Bail here, before anything starts, so the page never sees a throw.
    if (typeof globalThis === 'undefined') return;
    if (typeof cfg?.upload !== 'string' || !/^https:\/\//.test(cfg.upload)) return;
    // Before start: the first thing the recorder writes is this page's address.
    setPathMask(cfg.maskPath);
    rememberSearch(location.search);
    // Owner 2026-10-20 ("we track everything"): a visit in the server's sample (every visit now) is kept from its first
    // page, bounces included; a bounce is still a visit (0370 is_visit). Lean is left for a tag told not to sample.
    const wouldKeep = cfg.sample === true || keptSession(cfg.session) || KEY_PAGE.test(location.pathname);
    // Started early without the sample: lean, holding the page from its start, until the answer says keep.
    const keepNow = cfg.decision ? cfg.sample === true : wouldKeep;
    if (cfg.skip) watchSkips(cfg.skip);
    const startWith = {
      projectId: 'cvl',
      upload: cfg.upload,
      fallback: null,
      report: null,
      lean: !keepNow,
      content: true,
      // No cookies or storage of the recorder's own: the tag already keeps the session.
      track: false,
      modules: [],
      diagnostics: false,
    };
    // CVL-462 D31: arrived while the visitor is on a skipped page (an in-site move before this file loaded): start on
    // the next allowed page instead.
    if (cfg.skip?.(location.pathname)) {
      skipState().__cvlRecHeld = startWith;
      skipState().__cvlRecSkipped = Date.now();
    } else {
      rec()?.('start', startWith);
    }
    if (keepNow) {
      remember(cfg.session);
      cfg.decision?.then((d) => {
        if (d === 'off') stopFor(); // an "off" answer also cancels a start waiting on a skipped page
      }).catch(() => {
        /* the server still ENDs what it must (m=all) */
      });
      return;
    }
    let kept = false;
    let decided = !cfg.decision;
    let held: string | null = null;
    const keep = (reason: string): void => {
      if (kept) return;
      // Before the answer, a trigger is remembered, not sent: the answer may yet be 'off'.
      if (!decided) {
        held ??= reason;
        return;
      }
      kept = true;
      remember(cfg.session);
      try {
        // A start still held on a skipped page (CVL-462) has no recorder to upgrade yet: it starts kept instead.
        const held = skipState().__cvlRecHeld;
        if (held) held.lean = false;
        else rec()?.('upgrade', reason);
      } catch {
        /* never into the page */
      }
    };
    (window as unknown as { __cvlRecTrigger: (reason: string) => void }).__cvlRecTrigger = keep;
    addEventListener('error', () => keep('error'));
    addEventListener('unhandledrejection', () => keep('error'));
    cfg.decision?.then((d) => {
      if (d === 'off') {
        stopFor();
        return;
      }
      decided = true;
      if (d === 'keep' || wouldKeep) keep(d === 'keep' ? 'sample' : 'key');
      else if (held) keep(held);
    }).catch(() => {
      /* no answer: it stays lean and sends nothing */
    });
  } catch {
    /* the recorder never breaks the page it records */
  }
}

/**
 * Kept on the page (window), beside the recorder's own `__cvlRec`, so the one check a page and the start it holds
 * are always the same page's: `__cvlRecSkipped` = stopped for a skipped page, at; `__cvlRecHeld` = the first start's
 * options, held while the recorder arrived on a skipped page (never started yet).
 */
type SkipState = { __cvlRecSkip?: (p: string) => boolean; __cvlRecSkipped?: number; __cvlRecHeld?: Record<string, unknown> | null };
const skipState = (): SkipState => window as unknown as SkipState;

/** Stopped by the server's answer: the recorder, and any start still waiting on a skipped page. */
function stopFor(): void {
  skipState().__cvlRecHeld = null;
  skipState().__cvlRecSkipped = 0;
  rec()?.('stop');
}

/**
 * CVL-462 D31: Pages to skip skips the page, not the visit. The fork stops BEFORE an in-site move into a skipped page
 * (core/history.ts reads `__cvlRecSkip`), never restarts on one, and stamps `__cvlRecSkipped` with when. This check
 * starts the recorder again on the next allowed page (only after such a stop: a recorder ENDed or switched off stays
 * off) and records one marker there: how many seconds were skipped, never where. One check a page.
 * ponytail: a 250 ms address check, as the main tag's dormant boot; a history hook if it ever shows in a profile.
 */
function watchSkips(skip: (p: string) => boolean): void {
  const w = skipState();
  const installed = !!w.__cvlRecSkip;
  w.__cvlRecSkip = skip;
  if (installed) return;
  setInterval(() => {
    try {
      const since = w.__cvlRecSkipped;
      if (!since || w.__cvlRecSkip!(location.pathname)) return;
      w.__cvlRecSkipped = 0;
      const first = w.__cvlRecHeld;
      w.__cvlRecHeld = null;
      if (first) {
        rec()?.('start', first);
        return; // its first page: nothing was recorded before it to mark a gap in
      }
      rec()?.('start');
      rec()?.('event', 'cvl_skipped', String(Math.max(1, Math.round((Date.now() - since) / 1000))));
    } catch {
      /* never into the page */
    }
  }, 250);
}

function remember(session: string | undefined): void {
  try {
    if (session) sessionStorage.setItem(KEPT_KEY, session);
  } catch {
    /* no storage: later pages decide for themselves */
  }
}

(window as unknown as { __cvlRecStart: typeof startRecording }).__cvlRecStart = startRecording;

// E4: send what is queued when the tab is hidden or frozen — a mobile browser
// may never fire pagehide for a page it backgrounds and then discards.
const flushNow = (): void => {
  try {
    rec()?.('flush');
  } catch {
    /* never into the page */
  }
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushNow();
});
document.addEventListener('freeze', flushNow);
