/**
 * CVL-808 — THE SPEED BUDGET'S LCP, MEASURED IN REAL CHROMIUM.
 *
 * Lighthouse's simulated LCP did not track what visitors get on the scan pages (CVL-805: real Chromium painted at
 * ~0.8-0.9 s while the simulation read 2.3-3.0 s, and a fix that only moved the simulation was closed, #2291). Each
 * budget run therefore also loads the page in real Chromium, cold, under LIGHTHOUSE'S OWN mobile profile: its slow-4G
 * constants applied as DevTools throttling, its 4x CPU slowdown, its Moto G Power screen and user agent. They are read
 * from the installed Lighthouse, so the two measurements never drift apart. It reads:
 *
 *   fcpMs        first-contentful-paint
 *   lcpMs        the last largest-contentful-paint candidate once the page has SETTLED: the network quiet (500 ms),
 *                two frames, then no new LCP entry and no long task for 1 s (capped at 10 s), as Lighthouse waits for
 *                CPU quiet before it ends a trace. Without the CPU-quiet wait, a largest element a script paints
 *                after the network goes quiet was missed and LCP read ~4 s fast (#2366 review: 628 ms vs 4.5 s).
 *   formReadyMs  on a page with a scan form only: the later of DOMContentLoaded's end (every defer script, the form's
 *                submit handler among them, has run) and first paint (the form, static HTML near the top, is on
 *                screen). A page that should have the form and does not is a failed run.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const lh = await import(pathToFileURL(path.join(path.dirname(require.resolve('lighthouse/package.json')), 'core', 'config', 'constants.js')).href);
const slow4g = lh.throttling.mobileSlow4G;
const screen = lh.screenEmulationMetrics.mobile;

export const REAL_PROFILE = Object.freeze({
  latencyMs: slow4g.requestLatencyMs,
  downloadKbps: slow4g.downloadThroughputKbps,
  uploadKbps: slow4g.uploadThroughputKbps,
  cpuSlowdown: slow4g.cpuSlowdownMultiplier,
  width: screen.width,
  height: screen.height,
  deviceScaleFactor: screen.deviceScaleFactor,
  mobile: screen.mobile,
  userAgent: lh.userAgents.mobile,
});

/** The pages whose scan form has to be usable, and the form to wait for. */
export const FORM_PAGES = Object.freeze({ '/seo-audit': '#scanForm', '/agent-readiness': '#scanForm', '/webmcp': '#scanForm' });
export const formSelectorFor = (p) => FORM_PAGES[p] ?? null;

/** One headless Chromium for the whole budget run; each measurement gets its own cold context. */
export function launch(executablePath) {
  return require('playwright').chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
}

export async function measureReal(browser, url, { formSelector = null, timeoutMs = 60_000, quietMs = 1000, settleCapMs = 10_000 } = {}) {
  const p = REAL_PROFILE;
  const context = await browser.newContext({
    viewport: { width: p.width, height: p.height }, deviceScaleFactor: p.deviceScaleFactor, isMobile: p.mobile, hasTouch: p.mobile, userAgent: p.userAgent,
  });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    // As Lighthouse applies it (core/lib/emulation.js): kbps → bytes per second.
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: p.latencyMs, downloadThroughput: (p.downloadKbps * 1024) / 8, uploadThroughput: (p.uploadKbps * 1024) / 8,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: p.cpuSlowdown });
    await page.addInitScript(() => {
      window.__cvlLcp = null;
      new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__cvlLcp = e.startTime; })
        .observe({ type: 'largest-contentful-paint', buffered: true });
    });
    await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
    // A late candidate (an image, a swapped font) still counts; a page that never goes quiet is read as it stands.
    await page.waitForLoadState('networkidle', { timeout: timeoutMs }).catch(() => {});
    return await page.evaluate(async ({ sel, quiet, cap }) => {
      // Settle: a rendering update first (a page that never renders a frame, hidden or backgrounded, waits 1 s at most),
      // then quiet: no new LCP candidate and no long task for `quiet` ms.
      await new Promise((ok) => { requestAnimationFrame(() => requestAnimationFrame(ok)); setTimeout(ok, 1000); });
      await new Promise((ok) => {
        const start = performance.now();
        let last = start;
        const bump = () => { last = performance.now(); };
        const watchers = ['largest-contentful-paint', 'longtask'].map((type) => {
          const o = new PerformanceObserver(bump);
          try { o.observe({ type }); } catch { /* a type this Chromium lacks: nothing to wait on */ }
          return o;
        });
        const tick = () => {
          const now = performance.now();
          if (now - last >= quiet || now - start >= cap) { for (const o of watchers) o.disconnect(); ok(); } else setTimeout(tick, 100);
        };
        setTimeout(tick, 100);
      });
      if (sel && !document.querySelector(sel)) throw new Error(`no ${sel} on the page`);
      const nav = performance.getEntriesByType('navigation')[0];
      const fcp = performance.getEntriesByName('first-contentful-paint')[0];
      const fcpMs = fcp ? fcp.startTime : null;
      return { fcpMs, lcpMs: window.__cvlLcp, formReadyMs: sel ? Math.max(nav.domContentLoadedEventEnd, fcpMs ?? 0) : null };
    }, { sel: formSelector, quiet: quietMs, cap: settleCapMs });
  } finally {
    await context.close();
  }
}
