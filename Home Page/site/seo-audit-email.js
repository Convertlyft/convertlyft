/**
 * "EMAIL ME WHEN IT'S READY" ON THE FREE SCAN PAGES (SEO-1 story 33, the owner's
 * criterion 4; CVL-604 PR 6: /agent-readiness and /webmcp too).
 *
 * One email field on the waiting screen, gone once the scan is done (CVL-566
 * PR 2, owner Q5 2026-10-29: the "Send me this report" box CVL-508 put under the
 * wall was used once in 30 days and competed with the sign-up). The request goes to this
 * site's own /api/scan-email, which stores it; a cron sends the one email when
 * the scan finishes (on its next pass, for a scan already done) and deletes the
 * address as it does (migration 0207). Nothing is sent from the page, and the
 * address never goes to the crawler.
 *
 * /seo-audit always offers it. /agent-readiness and /webmcp (data-page on the
 * form) offer it only when GET /api/scan-email?capability lists their page (the
 * runtime flag scan_email_more_pages, default OFF), so nobody meets a field the
 * door would refuse; their request names the page, and the email links back to it.
 *
 * Its one event goes through seo-audit-events.js, where the page loads it. No
 * address ever rides on an event — only the scan's run id.
 *
 * CVL-988: Cloudflare Turnstile, shown only once the door asks for it (a 400
 * captcha_required carrying the PUBLIC site key), as the app's sign-in does
 * (TurnstileBox.jsx); nothing loads from Cloudflare until then. Solved, the
 * press that met it is sent again by itself, once; a token works once, so the
 * widget starts again after each request that carried one.
 */
window.CvlScanEmail = (function () {
  var $ = function (id) { return document.getElementById(id); };
  // CVL-567: while the email carries a link to a free account (the door's 202 says account: true), the address is
  // kept beside that link for 24 hours, so the note may not say it is deleted on sending. The owner's words (Q4,
  // 2026-11-01): owner-words.ts SCAN_ACCOUNT_PENDING.sentNote; seo-audit-email-account.test.ts pins the copy.
  var SENT_ACCOUNT = "We'll email the result to this address and keep it for 24 hours, so the email's button can open a free account for you.";

  var scanId = null;
  var asked = false;
  var page = $('emailForm').getAttribute('data-page') || '/seo-audit';
  var on = page === '/seo-audit';
  var check = null; // the person check, once the door has asked: { id, token }
  var resend = false; // a press is waiting for the check to be solved

  // ponytail: asked once per page view; a scan already running when the answer lands keeps the field hidden (no
  // late jump), the next one shows it.
  if (!on) {
    fetch('/api/scan-email?capability').then(function (r) { return r.json(); }).then(function (b) {
      on = !!(b && Array.isArray(b.pages) && b.pages.indexOf(page) >= 0);
    }).catch(function () { /* the door cannot be asked: no field */ });
  }

  /** A new scan on this page: an empty field, a fresh note. */
  function reset(id) {
    scanId = id;
    asked = false;
    resend = false;
    if (!on) return;
    $('emailForm').classList.remove('hidden');
    $('emailNote').classList.remove('hidden');
    $('emailBtn').disabled = false;
    $('emailNote').textContent = '';
  }

  /** The scan ended while the page was open: the field goes (the wall is the ask now). An address already given
   *  keeps its note; the email it asked for is still sent. */
  function finished() {
    if (!asked) $('emailNote').textContent = '';
    $('emailForm').classList.add('hidden');
  }

  /** The widget, in the form (so it goes with it), its height kept before it draws. */
  function showCheck(siteKey) {
    if (check) return;
    check = { id: null, token: null };
    var box = document.createElement('div');
    box.setAttribute('aria-label', 'Confirm you are a person');
    box.style.flexBasis = '100%';
    box.style.minHeight = '65px';
    $('emailForm').appendChild(box);
    var loaded = window.turnstile ? Promise.resolve(window.turnstile) : new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = function () { resolve(window.turnstile); };
      s.onerror = reject;
      document.head.appendChild(s);
    });
    loaded.then(function (t) {
      check.id = t.render(box, {
        sitekey: siteKey,
        callback: function (token) {
          check.token = token;
          if (resend) { resend = false; press(); }
        },
        'expired-callback': function () { check.token = null; },
        'error-callback': function () { check.token = null; }
      });
    }).catch(function () {
      check = null;
      box.remove();
      $('emailNote').textContent = 'The check could not load. Try again in a moment.';
    });
  }

  function press() {
    var email = $('scanEmail').value.trim();
    if (!scanId) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      $('emailNote').textContent = 'That does not look like an email address.';
      return;
    }
    if (check && !check.token) { resend = true; return; }
    $('emailBtn').disabled = true;
    var id = scanId;
    var when = 'during_scan';
    var body = page === '/seo-audit' ? { scanId: id, email: email } : { scanId: id, email: email, page: page };
    if (check) {
      body.captcha_token = check.token;
      check.token = null;
      window.turnstile.reset(check.id);
    }
    fetch('/api/scan-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) { return { status: r.status, body: b }; });
    }).then(function (res) {
      if (id !== scanId) return;
      if (res.status === 202) {
        asked = true;
        $('emailForm').classList.add('hidden');
        $('emailNote').textContent = res.body && res.body.account === true ? SENT_ACCOUNT
          : 'We will email the result to ' + email + ' once, when the scan finishes. '
            + 'The address is deleted when that email is sent. If the scan does not finish, nothing is sent and the address is deleted.';
        if (res.body && res.body.status === 'queued' && window.CvlScanEvents) window.CvlScanEvents.track('scan_email_requested', { crawl_run_id: id, when: when });
        return;
      }
      $('emailBtn').disabled = false;
      $('emailNote').textContent = (res.body && res.body.error) || 'We could not save that just now. Try again in a moment.';
      if (res.body && res.body.code === 'captcha_required' && typeof res.body.site_key === 'string') {
        // Only a press sent without a token is sent again by itself: a refused token waits for the next press.
        if (!body.captcha_token) resend = true;
        showCheck(res.body.site_key);
      }
    }).catch(function () {
      if (id !== scanId) return;
      $('emailBtn').disabled = false;
      $('emailNote').textContent = 'We could not save that just now. Try again in a moment.';
    });
  }

  $('emailForm').addEventListener('submit', function (e) {
    e.preventDefault();
    press();
  });

  return { reset: reset, finished: finished };
})();
