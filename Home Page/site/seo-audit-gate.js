/**
 * CVL-566 PR 2 — THE FREE SCAN'S WALL, REWRITTEN (owner Q4/Q5, Orch grill 2026-10-29; scan CRO report R2, R3, R10).
 *
 * The heading is the fixes, with the scan's own count of to-dos; the line under it, the pages of the site this scan
 * did not check, from the crawler's numbers only; then the free account in one sentence and, side by side, what the
 * free scan did against what the free account does. No total the crawler did not send, no promise to look again later, no
 * recordings or heatmaps. The cap's extras (credits, SEO reports) stay seo-audit-cap.js's.
 *
 * WORDS is owner-words.ts SCAN_GATE, plus SCAN_CAP.joinLine (a static page cannot import them;
 * apps/web/tests/seo-audit-gate.test.ts pins both); the table's two column heads are in seo-audit.html.
 */
window.CvlScanGate = (function () {
  var $ = function (id) { return document.getElementById(id); };
  var WORDS = {
    // CVL-601 (owner 2026-10-30, epic CVL-599 S1): the fixes are on the result, so the wall is the next step.
    headNext: 'Next: keep this audit and crawl up to 5,000 pages (covers most websites), free',
    headUncut: 'Next: check links to broken pages and pages built in the browser, free',
    headNone: 'See the rest, free',
    uncheckedSitemap: '{site}: {unchecked} of the {listed} pages your sitemap lists are not checked yet.',
    uncheckedSitemapOne: '{site}: 1 of the {listed} pages your sitemap lists is not checked yet.',
    uncheckedMore: '{site} has more pages than the {opened} this free scan reads.',
    rowPages: 'Pages',
    pagesAccount: 'Up to 5,000 pages (covers most websites) a month',
    rowBrowser: 'Pages built in the browser',
    browserScan: 'Not opened',
    browserAccount: 'Opened in a real browser',
    rowLinks: 'Links to broken pages',
    linksScan: 'Not checked',
    linksAccount: 'Checked',
    rowList: 'This list',
    listScan: 'At this link, or downloaded',
    listAccount: 'Kept in your account',
    rowCard: 'Card',
    cardScan: 'Not needed',
    cardAccount: 'Not needed',
    notChecked: 'What this free scan did not check',
    // CVL-608 (owner 2026-10-29 Q10 = A; Q17): the free result saved as PDF, marked without an account, clean with one.
    rowPdf: 'Saved as PDF',
    pdfScan: 'Marked “Free scan by Convertlyft” on every page',
    pdfAccount: 'Clean, ready to send to a client',
  };
  /** SCAN_CAP.joinLine, owner-approved 2026-10-28 (CVL-560), reworded 2026-11-10 (CVL-872): the free account in one sentence. */
  var JOIN_LINE = 'A free account crawls up to 5,000 pages (covers most websites) a month: pages built in the browser opened in a real one, and every to-do. No card.';

  /** The scanned address's host, as the visitor would say it; null when there is none to read. */
  function host(target) {
    try { return new URL(/^https?:\/\//i.test(target) ? target : 'https://' + target).host.replace(/^www\./, ''); } catch (e) { return null; }
  }

  /** CVL-608: the mark a printed free result carries (its words are in seo-audit.html, so it fails closed) comes off
   *  only when this browser is proven signed in (asked once; no answer keeps it). */
  var asked = false;
  function mark() {
    if (asked) return;
    asked = true;
    window.fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' }).then(function (res) {
      return res.status === 200 ? res.json() : null;
    }).then(function (s) {
      if (s && s.email) document.documentElement.classList.add('cvl-signed-in');
    }).catch(function () { /* signed out as far as the paper knows */ });
  }

  function row(head, scan, account) {
    var tr = document.createElement('tr'), th = document.createElement('th');
    th.scope = 'row'; th.textContent = head; tr.appendChild(th);
    for (var i = 0, cells = [scan, account]; i < cells.length; i++) {
      var td = document.createElement('td'); td.textContent = cells[i]; tr.appendChild(td);
    }
    return tr;
  }

  /** `found`: the cards the page drew (shown and held back), only for a crawler that sends no total. `ctx`: the
   *  stream's maxPages, queued and target. */
  function render(s, ctx, found) {
    // The crawler's own total (what the severity boxes add up to); the summary names only its top few, so the cards
    // drawn can be fewer (funnel review 2026-10-29, HIGH).
    var n = Number(s.findings) > 0 ? Number(s.findings) : Number(found) || 0, opened = Number(s.pagesOpened) || 0, listed = Number(s.sitemapDeclared) || 0;
    // CVL-603: an older scan id the claim doors refuse has nothing to keep (seo-audit.js doors()).
    var keep = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s.runId || ''));
    mark();

    // CVL-765: a page a bot check or a rate limit answered was opened, not checked. The pages checked are the audited
    // ones (seo-audit-score.js walls()); a crawler that walled pages without saying how many of the opened gives no
    // count, so nothing here is counted (fail closed).
    var na = s.notAssessed || {};
    var w = window.CvlScanScore ? window.CvlScanScore.walls(s)
      : { audited: opened, known: false, any: (Number(na.botProtection) || 0) + (Number(na.rateLimit) || 0) }; // fail closed
    var counted = w.known || !w.any, checked = w.audited;

    // The pages not checked: an exact sitemap count over the pages checked, else "more" when the scan stopped at its
    // cap with more to read (seo-audit-cap.js's test) or, with no count, when the sitemap lists more than it read.
    var site = host((ctx && ctx.target) || '') || 'Your site', sub = '';
    var exact = s.sitemapDeclaredIsLowerBound !== true;
    if (counted && exact && listed > checked) {
      sub = (listed - checked === 1 ? WORDS.uncheckedSitemapOne : WORDS.uncheckedSitemap).replace('{site}', site)
        .replace('{unchecked}', (listed - checked).toLocaleString('en-US')).replace('{listed}', listed.toLocaleString('en-US'));
    } else if ((!counted && exact && listed > opened) || (window.CvlScanCap && window.CvlScanCap.capped(s, ctx || {}))) {
      sub = WORDS.uncheckedMore.replace('{site}', site).replace('{opened}', String(opened));
    }
    $('gateSub').textContent = sub;
    $('gateSub').classList.toggle('hidden', !sub);
    // CVL-872 S7: with no pages left unchecked to name, the next step is the two checks the free scan never runs (the
    // table's rows below); a scan with pages left keeps "crawl up to 5,000 pages".
    $('gateHead').textContent = n > 0 && keep ? (sub ? WORDS.headNext : WORDS.headUncut) : WORDS.headNone;
    $('gateBody').textContent = JOIN_LINE;

    var rows = $('gateRows');
    rows.innerHTML = '';
    if (counted) rows.appendChild(row(WORDS.rowPages, String(checked), WORDS.pagesAccount));
    rows.appendChild(row(WORDS.rowBrowser, WORDS.browserScan, WORDS.browserAccount));
    rows.appendChild(row(WORDS.rowLinks, WORDS.linksScan, WORDS.linksAccount));
    rows.appendChild(row(WORDS.rowList, WORDS.listScan, WORDS.listAccount));
    rows.appendChild(row(WORDS.rowPdf, WORDS.pdfScan, WORDS.pdfAccount));
    rows.appendChild(row(WORDS.rowCard, WORDS.cardScan, WORDS.cardAccount));

    // The list held S35 arm A's held-back count; with the experiment retired (CVL-601, owner Q5) it has no item.
    $('gateList').classList.toggle('hidden', !$('gateList').children.length);
    // The full "Not measured" list now sits under the wall: one link down to it, when there is one.
    var nm = ($('notMeasured').textContent || '') !== '';
    $('gateNotChecked').firstChild.textContent = WORDS.notChecked;
    $('gateNotChecked').classList.toggle('hidden', !nm);
    $('resultMore').classList.toggle('hidden', !nm && $('agentTeaser').classList.contains('hidden'));
  }

  return { render: render };
})();
