/**
 * The boot body, shared by BOTH boot artifacts (TAG-OPTIMIZATION Q2/Q3):
 *
 *  - `boot-lite.ts`  -> /tracker.js        no swap engine (~1 KB). A `?cvl_preview` owner visit
 *                                          lazy-loads /swap.js and runs the preview with it.
 *  - `boot.ts`       -> /tracker-swaps.js  today's boot: the swap engine runs pre-paint. The serve
 *                                          route picks this file only when tracker_config.swaps exists.
 *
 * Each ENTRY holds the `__CVL_CONFIG__` sentinel literal itself and passes it in, so the sentinel
 * appears exactly once in each built file (the route does ONE replace). Everything else — the
 * capture shim, `__cvlB`, the device mark, the picker loader, the main injection, the double-install
 * guard — is this one function, so the two files cannot drift apart.
 */
import { BOOT_CONTRACT, BOOT_EVENT_TYPES, type BootState } from './boot-contract';
import { captureDeviceMark } from './device-mark';
import { ver } from './ver';

type RunSwaps = (win: Window & typeof globalThis, baked: unknown) => unknown;

export function boot(cfgRaw: string, runSwaps: RunSwaps | null): void {
  try {
    const script =
      (document.currentScript as HTMLScriptElement | null) ??
      document.querySelector<HTMLScriptElement>('script[data-workspace-key]');
    if (!script) return;
    if (!script.getAttribute('data-workspace-key')) return;

    const w = window as unknown as { __cvlB?: BootState; convertlyft?: unknown; __cvlSwap?: RunSwaps };
    // Double-install guard — same rule as the main tag: second copy no-ops. Only the tag's own API
    // counts: an element with id="convertlyft" is also window.convertlyft (named access). CVL-935.
    if (w.__cvlB || (w.convertlyft as { track?: unknown } | undefined)?.track) {
      try { console.warn('[convertlyft] tracker already installed — second install ignored'); } catch { /* no console */ }
      return;
    }

    // Errors room Task 5 — synchronously, before a hash-routed app reads #cvl_mark= as a route.
    captureDeviceMark();

    const state: BootState = { c: BOOT_CONTRACT, s: script, cfg: cfgRaw, q: [], h: [] };
    w.__cvlB = state;

    // SWAP FIRST, BUFFER SECOND (full boot only). The engine never throws and never sends.
    if (runSwaps) {
      try {
        if (cfgRaw.charAt(0) === '{') runSwaps(window, JSON.parse(cfgRaw) as unknown);
      } catch { /* a malformed bake leaves the page exactly as its author wrote it */ }
    }

    for (const type of BOOT_EVENT_TYPES) {
      const fn: EventListener = (ev) => {
        try {
          (ev as Event & { __cvlT?: unknown }).__cvlT =
            (ev.composedPath && ev.composedPath()[0]) || ev.target;
          if (state.q.length < 200) state.q.push([type, ev]);
        } catch { /* never break the host page */ }
      };
      const opts: AddEventListenerOptions = { capture: true };
      if (type === 'touchstart' || type === 'touchend') opts.passive = true;
      addEventListener(type, fn, opts);
      state.h.push([type, fn]);
    }

    const origin = new URL(script.src || location.href, location.href).origin;
    const load = (file: string, onload?: () => void): void => {
      const el = document.createElement('script');
      el.src = origin + file + ver(file);
      el.async = true;
      if (onload) el.onload = onload;
      document.head.appendChild(el);
    };
    // CVL-388 (every visit recorded): a recording site's recorder downloads beside the main tag, not after it — the
    // keyed tag says so (`rec`, the serve route's bake) or this visitor's cached answer does (site-config.ts cacheKey).
    // A preload only fetches; the replay lane decides whether it runs.
    const main = (): void => {
      try {
        // ONE test over both: the bake, then the cache entry as writeCache keeps it (parseConfig's key order).
        if (script.getAttribute('data-cvl-replay') !== 'false'
          && /"rec":true|"replayOn":true,"recorder":"rec","replayState":"(?!paused)/.test(cfgRaw + localStorage.getItem('cvl_cfg_' + script.getAttribute('data-workspace-key')))) {
          document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'preload', as: 'script', href: origin + '/rec.js' + ver('/rec.js') }));
        }
      } catch { /* storage denied: the lane loads it as before */ }
      load('/tracker-main.js');
    };

    // THE OWNER'S PREVIEW (§6.6) — only with ?cvl_preview=. The request carries this tag's own key.
    // Lite has no engine, so it fetches the preview AND /swap.js in parallel and applies when both land.
    try {
      const token = new URLSearchParams(location.search).get('cvl_preview');
      if (token) {
        const k = encodeURIComponent(script.getAttribute('data-workspace-key') || '');
        const preview = fetch(`${origin}/connect/swaps/preview?token=${encodeURIComponent(token)}&k=${k}`)
          .then((r) => (r.ok ? r.json() : null));
        const apply = (run: RunSwaps | undefined): void => {
          preview
            .then((p) => { if (p && run) run(window, { swaps: p }); })
            .catch(() => { /* a preview that cannot load leaves the page alone */ });
        };
        if (runSwaps) apply(runSwaps);
        else load('/swap.js', () => apply(w.__cvlSwap));
      }
    } catch { /* never break the host page */ }
    // G7: the owner's point-and-click picker — only when the Swaps room opened this page to pick.
    try {
      if (window.opener && /[?&]cvl_pick(=|&|$)/.test(location.search)) load('/picker.js');
    } catch { /* never break the host page */ }
    // SHOPIFY CONSENT (owner ruling D3, 2026-10-15) — opt-in, set only by the Shopify app's theme
    // embed. The main tag mints identity and sends; it loads only once Shopify's consent API says
    // analytics is allowed, now or when the visitor decides. Until then the shim buffers in memory
    // (capped) and swaps still run. No API, or one that will not load: nothing loads (fail closed).
    // Every other install loads at once: the 08-14 rule (DNT/GPC stamped, not enforced) stands.
    if (script.getAttribute('data-cvl-consent') === 'shopify') {
      let started = false;
      const start = (): void => {
        if (!started) {
          started = true;
          main();
        }
      };
      type Privacy = { analyticsProcessingAllowed?: () => boolean };
      const s = (window as unknown as { Shopify?: { loadFeatures?: (f: unknown[], cb: (e?: unknown) => void) => void; customerPrivacy?: Privacy } }).Shopify;
      document.addEventListener('visitorConsentCollected', (e) => {
        if ((e as CustomEvent<{ analyticsAllowed?: boolean }>).detail?.analyticsAllowed) start();
      });
      s?.loadFeatures?.([{ name: 'consent-tracking-api', version: '0.1' }], (error) => {
        try {
          if (!error && s.customerPrivacy?.analyticsProcessingAllowed?.()) start();
        } catch { /* never break the host page */ }
      });
      return;
    }
    main();
  } catch {
    /* swallow — never break the host page */
  }
}
