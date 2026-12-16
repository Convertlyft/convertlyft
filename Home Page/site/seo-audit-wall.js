/**
 * THE FREE SCAN'S RECORD, ON THE PAGE (S35, retired as an experiment by CVL-601).
 *
 * Every scan request is reported to this site's /api/scan-wall, which records it (crawl_requested: the epic's baseline
 * and the daily job read it). A result link opened again asks the same door, which answers from its record.
 *
 * The S35 wall test this file once ran (arm A: the top 3 cards and a sign-up wall) was never started and is retired:
 * free audit v2 shows every fix (owner Q5, 2026-10-29; migration 0509 stops it). So nothing here assigns an arm, waits
 * for one or logs an exposure any more. The guardrail events stay, through seo-audit-events.js, once per (visitor, run):
 * scan_first_page_shown and scan_problem_shown. share_link_opened, a guardrail too, is sent by seo-audit.js's
 * reopen() for every scan page (W-4 S2).
 *
 * Not loaded on /agent-readiness: seo-audit.js runs there with every hook a no-op.
 */
window.CvlScanWall = (function () {
  var run = null, acceptedAt = 0;

  function report(method, body) {
    var init = { method: method, credentials: 'same-origin' };
    if (body) { init.headers = { 'content-type': 'application/json' }; init.body = JSON.stringify(body); }
    try { fetch('/api/scan-wall', init).catch(function () {}); } catch (e) { /* the record never costs the scan */ }
  }

  /** What the crawler answered the scan request: reported either way. */
  function requested(status, body) {
    if (status === 200 && body && body.scanId) {
      run = body.scanId; acceptedAt = Date.now();
      report('POST', { scanId: body.scanId, outcome: body.cached ? 'cached' : 'accepted', status: 200 });
    } else {
      run = null; acceptedAt = 0;
      report('POST', { scanId: null, outcome: 'refused', status: status });
    }
  }

  /** A result link opened again: the door answers from its record. */
  function reopened(id) {
    run = id; acceptedAt = 0;
    report('GET', null);
  }

  function firstPage() {
    if (!run || !acceptedAt || !window.CvlScanEvents) return;
    window.CvlScanEvents.trackOnce('scan_first_page_shown', run, { crawl_run_id: run, ms_since_accept: Date.now() - acceptedAt });
  }

  /** `head` is the page's own heading for the problem: no address, no detail. */
  function problem(head) {
    if (!run || !window.CvlScanEvents) return;
    window.CvlScanEvents.trackOnce('scan_problem_shown', run, { crawl_run_id: run, problem: head });
  }

  return { requested: requested, reopened: reopened, firstPage: firstPage, problem: problem };
})();
