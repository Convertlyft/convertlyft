/**
 * THE FREE SCAN PAGE'S ONE DOOR TO THE CONVERTLYFT TAG (S33).
 *
 * The tag loads after the page scripts, and an event fired before it is there
 * would be lost, so `track` waits for `window.convertlyft` for ten seconds
 * and then lets the event go. `trackOnce` counts an event once per visitor
 * and run: the browser remembers it only once the tag has taken it, so a tag
 * that never loaded does not cost the next visit its count. No address or
 * other personal data rides on any event, only the spider's run id.
 */
window.CvlScanEvents = (function () {
  var thisPage = {};

  function track(name, props, onSent) {
    var tries = 0;
    (function attempt() {
      var tag = window.convertlyft;
      if (tag && typeof tag.track === 'function') {
        try { tag.track(name, props); if (onSent) onSent(); } catch (e) { /* the tag never throws into a page; neither do we */ }
        return;
      }
      if (++tries < 20) setTimeout(attempt, 500);
    })();
  }

  function trackOnce(name, runId, props) {
    var key = 'cvl_ev_' + name + '_' + runId;
    if (thisPage[key]) return;
    try { if (localStorage.getItem(key)) return; } catch (e) { /* private mode: this page's memory only */ }
    thisPage[key] = true;
    track(name, props, function () { try { localStorage.setItem(key, '1'); } catch (e) { /* as above */ } });
  }

  /** R1 (scan CRO 2026-10-28): a click on the wall's three doors and on the header's
   *  "Start free" (signed in, signed-in.js makes it /app: not counted). With scan_claimed (same crawl_run_id, same
   *  visitor) it tells "never clicked" from "clicked and dropped in sign-up". Every press is sent (the tag's fetch
   *  with keepalive outlives the page leaving for OAuth); the header has no run before a scan.
   *  THE WEEKLY NUMBER (owner Q1, CVL-566): DISTINCT (visitor, crawl_run_id) with scan_gate_click placement=gate
   *  (next_step since CVL-601) ÷ DISTINCT (visitor, crawl_run_id) with scan_wall_viewed. Raw counts can pass 100%
   *  (repeat presses, reloads).
   *  RETIRED (CVL-601, owner 2026-10-29: the cards show their fix, so there is no fix link): scan_fix_link_click,
   *  placement fix_link. The name stays reserved and is never reused (owner Q2). */
  function clicked(e) {
    var t = e.target, shown = window.CvlScanResult && window.CvlScanResult.onScreen();
    if (!t || !t.closest) return;
    // W-4 S2: a page that reads its own result (/agent-readiness) draws no SEO summary, so nothing is on screen by
    // that measure. While its doors are in view they count for the scan they carry (seo-audit.js doors()), the one a
    // sign-up through them claims. Its door clicks are placement agent_gate: that page has no wall, so they stay out of
    // the weekly number's gate ÷ wall-viewed ratio (Orch, 31 Oct).
    if (!shown && window.CvlScanResult && window.CvlScanResult.done) shown = doorsScan();
    var head = t.closest('header a[href="/start"]'), door = !head && t.closest('#gateGoogle, #gateGithub, #gateCta');
    if (!head && !(shown && door)) return;
    var props = {};
    if (shown) props.crawl_run_id = shown.runId;
    // placement: where the click was (next_step | agent_gate | header here; waiting | sticky | score in seo-audit-offers.js). CVL-601
    // (owner 2026-10-30, Q3): the wall is the next step now, so its doors say next_step (they said gate).
    // /start offers all three ways in, so the header's is 'start'; gateGoogle -> google.
    // CVL-787 VS2: /seo-audit's one "Start free" carries data-method="start"; the email link elsewhere is 'email'.
    props.method = head ? 'start' : door.id === 'gateCta' ? (door.getAttribute('data-method') || 'email') : door.id.slice(4).toLowerCase();
    props.placement = head ? 'header' : shown && shown.own ? 'agent_gate' : 'next_step';
    track('scan_gate_click', props);
  }
  function doorsScan() {
    var gate = document.getElementById('gate'), cta = document.getElementById('gateCta');
    if (!gate || !cta || gate.closest('.hidden')) return null;
    var m = /[?&]scan=([^&#]+)/.exec(cta.getAttribute('href') || '');
    return m ? { runId: decodeURIComponent(m[1]), ids: [], arm: null, own: true } : null;
  }
  var head = document.querySelector('header');
  if (head) head.addEventListener('click', clicked);
  ['gate', 'issues'].forEach(function (id) { var el = document.getElementById(id); if (el) el.addEventListener('click', clicked); });

  return { track: track, trackOnce: trackOnce };
})();
