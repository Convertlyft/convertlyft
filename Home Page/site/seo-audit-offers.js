/**
 * CVL-566 (owner "do it all now", 2026-10-29; scan CRO report R6, R8) — TWO MORE PLACES TO SIGN UP FROM.
 *
 * WHILE IT RUNS (R6): under the waiting screen, the free account and its two one-click doors. The doors carry the
 * scan (seo-audit.js doors), so an account made from them lands on this result. Gone when the scan ends, and so is
 * "Tell me in this browser when it is done", which had nothing left to tell.
 *
 * ON A PHONE (R8): once "What we found" is on screen or scrolled past (CVL-599 handoff, owner 11-03: 26 of 84 result
 * viewers never reached the wall) and while the wall is out of view, a slim bar at the bottom whose button goes to the
 * wall. Its count is the sitemap's pages not checked (a walled page is not checked, CVL-765), only when the count is exact.
 *
 * UNDER THE SCORE (CVL-599 handoff): one line, the wall's own heading as it was drawn (seo-audit-gate.js), linking to the
 * wall. No words of its own; hidden when the result has no score.
 *
 * Each click is scan_gate_click with its placement (waiting | sticky | score), as the wall's own are (seo-audit-events.js).
 * WORDS is owner-words.ts SCAN_OFFERS (a static page cannot import it; seo-audit-offers.test.ts pins it); the bar's
 * button words are in seo-audit.html.
 */
window.CvlScanOffers = (function () {
  var $ = function (id) { return document.getElementById(id); };
  var WORDS = {
    waitHead: 'While this runs',
    waitBody: 'Save this result to a free account. It crawls up to 5,000 pages (covers most websites) a month, and opens pages built in the browser in a real browser. No card.',
    stickyCount: '{unchecked} pages not checked',
    stickyCountOne: '1 page not checked',
  };
  var run = null, io = null, past = false, wallInView = false;
  var door = document.createElement('p'), doorLink = document.createElement('a');
  door.className = 'body hidden'; door.id = 'scoreDoor'; door.style.marginTop = '8px';
  doorLink.className = 'tlink'; doorLink.href = '#gate'; door.appendChild(doorLink);
  $('scoreBlock').parentNode.insertBefore(door, $('scoreBlock').nextSibling);

  function track(props) {
    if (window.CvlScanEvents && run) {
      props.crawl_run_id = run;
      window.CvlScanEvents.track('scan_gate_click', props);
    }
  }

  /** The scan has an id: the wait card's doors carry it, and it is the run every click names. */
  function started(id) {
    run = id;
    $('waitGoogle').closest('form').setAttribute('action', '/api/auth/google/start?scan=' + encodeURIComponent(id));
    $('waitGithub').closest('form').setAttribute('action', '/api/auth/github/start?scan=' + encodeURIComponent(id));
    // CVL-872 S4a (owner Q3 = A): the bar's button and the score's link open the account's door with this scan, as the
    // wall's "Start free" does (seo-audit.js doors: only a scan the claim takes); reset() points them back at the wall.
    $('stickyGo').setAttribute('href', '/start?scan=' + encodeURIComponent(id));
    doorLink.setAttribute('href', '/start?scan=' + encodeURIComponent(id));
  }

  /** The crawler says the run is going (its first open frame): only then is there a wait to offer the account in.
   *  A reopened or cached result that is already done never shows the card. */
  function running() { $('waitOffer').classList.remove('hidden'); }

  /** The scan ended: nothing left to wait for. */
  function finished() {
    $('waitOffer').classList.add('hidden');
    $('notifyRow').classList.add('hidden');
  }

  // The bar is fixed over the page's foot: while it shows, the page gets its height as room at the bottom, so it never
  // covers the last lines or their taps (review of #2113).
  function place() {
    var on = past && !wallInView;
    $('stickyBar').classList.toggle('hidden', !on);
    document.body.style.paddingBottom = on && $('stickyBar').offsetHeight ? $('stickyBar').offsetHeight + 'px' : '';
  }

  /** The result is on screen: the bar's words from its numbers, and when to show it. */
  function result(s) {
    var opened = Number(s.pagesOpened) || 0, listed = Number(s.sitemapDeclared) || 0;
    // CVL-765: the pages checked are the audited ones (seo-audit-score.js walls()); walled pages with no count of them:
    // no count here (the wall's own rule, seo-audit-gate.js).
    var na = s.notAssessed || {};
    var w = window.CvlScanScore ? window.CvlScanScore.walls(s)
      : { audited: opened, known: false, any: (Number(na.botProtection) || 0) + (Number(na.rateLimit) || 0) }; // fail closed
    var exact = (w.known || !w.any) && listed > w.audited && s.sitemapDeclaredIsLowerBound !== true;
    var left = listed - w.audited;
    $('stickyCount').textContent = !exact ? '' : left === 1 ? WORDS.stickyCountOne : WORDS.stickyCount.replace('{unchecked}', left.toLocaleString('en-US'));
    $('stickyCount').classList.toggle('hidden', !exact);
    run = s.runId || run;
    // The wall has drawn its heading by now (seo-audit-result.js renders the gate first).
    doorLink.textContent = $('gateHead').textContent;
    door.classList.toggle('hidden', $('scoreBlock').classList.contains('hidden') || !doorLink.textContent);
    if (io) io.disconnect();
    past = false; wallInView = false; place();
    if (typeof IntersectionObserver !== 'function') return;
    io = new IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        if (e.target.id === 'gate') wallInView = e.isIntersecting;
        else past = e.isIntersecting || e.boundingClientRect.top < 0;
      }
      place();
    });
    io.observe($('resultHead'));
    io.observe($('gate'));
  }

  /** A new scan on this page: back to the start. */
  function reset() {
    if (io) io.disconnect();
    io = null; past = false; wallInView = false; run = null;
    $('stickyBar').classList.add('hidden');
    document.body.style.paddingBottom = '';
    $('waitOffer').classList.add('hidden');
    door.classList.add('hidden');
    $('stickyGo').setAttribute('href', '#gate'); doorLink.setAttribute('href', '#gate'); // CVL-872: no scan yet, the wall
  }

  $('waitHead').textContent = WORDS.waitHead;
  $('waitBody').textContent = WORDS.waitBody;
  // gateGoogle -> google, as the wall's doors are named (seo-audit-events.js).
  ['waitGoogle', 'waitGithub'].forEach(function (id) {
    $(id).addEventListener('click', function () { track({ method: id.slice(4).toLowerCase(), placement: 'waiting' }); });
  });
  // CVL-872 S4a: a link that opens /start says start, as the wall's door does; one that still goes to the wall says jump.
  var how = function (a) { return a.getAttribute('href').charAt(0) === '#' ? 'jump' : 'start'; };
  $('stickyGo').addEventListener('click', function () { track({ method: how(this), placement: 'sticky' }); });
  doorLink.addEventListener('click', function () { track({ method: how(this), placement: 'score' }); });

  return { started: started, running: running, finished: finished, result: result, reset: reset };
})();
