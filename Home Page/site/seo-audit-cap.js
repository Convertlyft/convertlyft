/**
 * CVL-560 — THE WALL WHEN A FREE SCAN STOPPED AT ITS CAP (owner, 2026-10-28).
 *
 * The scan read as many pages as it may (the open frame's maxPages) and the site has more: its sitemap lists more,
 * or the crawler still had pages queued. Then the wall says so from those numbers, offers the free account and links
 * SEO reports with this site filled in (the report is never started from here). Everything else keeps the wall's own
 * words. A sitemap count that is missing, or only a lower bound, is never printed.
 *
 * WORDS is owner-words.ts SCAN_CAP (a static page cannot import it; seo-audit-scan-cap.test.ts pins it). Its events
 * go through seo-audit-events.js, once per visitor and run.
 */
window.CvlScanCap = (function () {
  var $ = function (id) { return document.getElementById(id); };
  // CVL-566 PR 2: the heading, the pages-not-checked line and the join sentence are the wall's own now
  // (seo-audit-gate.js, owner Q4); SCAN_CAP's headSitemap / headNoSitemap stay the MCP scan's `next`.
  var WORDS = {
    credits: 'Bigger than 5,000 pages? Credits buy more pages: 1 credit a page, $10 for 5,000.',
    continue: 'Continue this report in SEO reports',
  };
  /** Free's pages a month in full (pricing-v2.ts FREE_STEP.pagesPerMonth, what 0353 enforces): over it, the credits sentence. */
  var FREE_PAGES = 5000;
  var DOORS = ['gateGoogle', 'gateGithub', 'gateCta'];
  /** The run whose wall is the cap's, and whether a sitemap said so; null when the wall is the usual one. */
  var on = null;

  function ev() { return window.CvlScanEvents; }

  /** `ctx`: { maxPages, queued, target } from the stream (seo-audit.js). */
  function capped(s, ctx) {
    var opened = Number(s.pagesOpened) || 0, max = Number(ctx && ctx.maxPages) || 0;
    if (!max || opened < max) return false;
    return (Number(s.sitemapDeclared) || 0) > opened || (Number(ctx.queued) || 0) > 0;
  }

  function clear() {
    for (var i = 0, ids = ['capMore']; i < ids.length; i++) {
      var el = $(ids[i]);
      if (el) el.parentNode.removeChild(el);
    }
    on = null;
  }

  function line(tag, id, cls, words) {
    var el = document.createElement(tag);
    el.id = id; el.className = cls; el.textContent = words;
    return el;
  }

  /** Builds the cap's wall when this run is capped and returns true; otherwise leaves the wall as it is. */
  function render(s, ctx, runId) {
    clear();
    if (!$('gate') || !capped(s, ctx || {})) return false;
    var listed = Number(s.sitemapDeclared) || 0;
    var exact = listed > s.pagesOpened && s.sitemapDeclaredIsLowerBound !== true;
    // Review of #1781 (owner 2026-10-30): no "Get the full audit free" label here; the box's own heading asks once.
    var more = document.createElement('div'); more.id = 'capMore';
    if (listed > FREE_PAGES) more.appendChild(line('p', 'capCredits', 'body', WORDS.credits));
    var p = document.createElement('p'); p.className = 'body'; p.style.marginTop = '8px';
    var a = line('a', 'capContinue', 'tlink', WORDS.continue);
    a.href = '/app/#/seo-reports?url=' + encodeURIComponent((ctx && ctx.target) || '');
    a.addEventListener('click', function () {
      if (on && ev()) ev().trackOnce('scan_cap_continue_clicked', on.run, { crawl_run_id: on.run });
    });
    p.appendChild(a); more.appendChild(p);
    var risk = $('gate').querySelector('.risk');
    $('gate').insertBefore(more, risk);
    on = { run: runId || s.runId, sitemap: exact };
    return true;
  }

  /** The run ended with the cap's wall on screen. */
  function shown() {
    if (on && ev()) ev().trackOnce('scan_cap_shown', on.run, { crawl_run_id: on.run, sitemap: on.sitemap });
    // CVL-872 S4d: once a run, gads.js counts it in Ads as "Audit hit page limit" (secondary, not bid on).
    if (on && !on.ads) { on.ads = true; document.dispatchEvent(new Event('cvl:audit-cap-shown')); }
  }

  // The doors are the wall's own buttons: a press on one while the wall is the cap's says which.
  function wire() {
    DOORS.forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener('click', function () {
        if (on && ev()) ev().trackOnce('scan_cap_join_clicked', on.run, { crawl_run_id: on.run, button: id === 'gateCta' ? (el.getAttribute('data-method') || 'email') : id.slice(4).toLowerCase() });
      });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();

  return { render: render, shown: shown, clear: clear, capped: capped };
})();
