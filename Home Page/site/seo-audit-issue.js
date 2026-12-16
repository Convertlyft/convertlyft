/**
 * CVL-562 — A FREE SCAN'S ISSUE LINE OPENS (owner, 2026-10-28).
 *
 * People clicked the line under an issue ("Index · warning · on 5 of 6 pages") and nothing happened: it read as
 * something that opens. Now that line is a real button (keyboard, aria-expanded) and opens what the scan measured
 * for that issue: how many pages it was on, and the pages the crawler named, when it sent them. Nothing else, and
 * nothing computed here: every number is the result's own. The card's "How to fix this" link keeps its #gate: since
 * CVL-566 the cap wall's "Get the full audit free" sits inside #gate, so one jump serves both.
 *
 * WORDS is owner-words.ts SCAN_ISSUE (a static page cannot import it; seo-audit-issue-open.test.ts pins it). The
 * first open of each issue in a run sends scan_issue_opened, once per visitor (seo-audit-events.js).
 *
 * CVL-599 handoff (to-do ba98b5f2): people still clicked the card's title and lines (dead clicks on div.issue, p.body,
 * h4), so a click anywhere on the card that lands on no control of its own opens and closes it too, through the same
 * button. A click inside the opened panel, or on a link, button, field or toggle, is left alone.
 */
window.CvlScanIssue = (function () {
  var WORDS = {
    onOf: 'Found on {n} of the {of} pages checked for it.',
    onOne: 'Found on the one page checked for it.',
    onPages: 'Found on {n} pages.',
    onPage: 'Found on 1 page.',
    siteWide: 'About the whole site, not one page.',
    pages: 'The pages it was on:',
    pagesSome: 'Some of the pages it was on:',
  };
  var seq = 0, EX_SHOWN = 3;

  // The query stays: /b?x=1 and /b?x=2 are two pages. When the examples span more than one origin (www and not, http
  // and https), each keeps its own, or both would read "/".
  function origin(u) { try { return new URL(u).origin; } catch (e) { return ''; } }
  function path(u, full) { try { var x = new URL(u); return (full ? x.origin : '') + (x.pathname || '/') + x.search; } catch (e) { return String(u); } }
  function isPhone() { return typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 640px)').matches; }

  /** `m`: { id, n, of, site } — the result's own pagesAffected / pagesMeasured (or pageCount) and site-level flag. */
  function measured(m) {
    if (m.site) return WORDS.siteWide;
    var n = Number(m.n) || 0, of = Number(m.of) || 0;
    if (of === 1 && n === 1) return WORDS.onOne;
    if (of > 0) return WORDS.onOf.replace('{n}', n).replace('{of}', of);
    return n === 1 ? WORDS.onPage : WORDS.onPages.replace('{n}', n);
  }

  function para(cls, words) { var p = document.createElement('p'); p.className = cls; p.textContent = words; return p; }

  /** Turns card `d`'s issue line (its last p.body) into the button, and adds the closed panel after it. */
  function panel(d, samples, m) {
    var lines = d.querySelectorAll('p.body'), line = lines[lines.length - 1];
    var id = 'issueMore' + (++seq);
    var btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'body issueline'; btn.textContent = line ? line.textContent : '';
    btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-controls', id);
    btn.setAttribute('data-issue', m.id || '');
    var box = document.createElement('div'); box.className = 'issuemore'; box.id = id; box.hidden = true;
    box.appendChild(para('body', measured(m)));
    var full = (samples || []).some(function (u) { return origin(u) !== origin(samples[0]); });
    var paths = (samples || []).map(function (u) { return path(u, full); });
    if (paths.length) {
      // The crawler sends at most 10: fewer than the pages affected is some of them, not the list.
      box.appendChild(para('body', paths.length < (Number(m.n) || 0) ? WORDS.pagesSome : WORDS.pages));
      var fold = paths.length > EX_SHOWN && isPhone();
      box.appendChild(para('ex', (fold ? paths.slice(0, EX_SHOWN) : paths).join('  ·  ')));
      if (fold) {
        var more = document.createElement('details'); more.className = 'exmore';
        var sum = document.createElement('summary'); sum.textContent = 'Show all ' + paths.length;
        more.appendChild(sum); more.appendChild(para('ex', paths.slice(EX_SHOWN).join('  ·  ')));
        box.appendChild(more);
      }
    }
    if (line) line.parentNode.replaceChild(btn, line); else d.appendChild(btn);
    btn.parentNode.insertBefore(box, btn.nextSibling);
  }

  /** After a result is drawn: the buttons open and close. `ids` is the shown order. */
  function wire(root, runId, ids) {
    var btns = root.querySelectorAll('button.issueline');
    for (var i = 0; i < btns.length; i++) {
      btns[i].addEventListener('click', toggle(btns[i], runId, ids));
      var card = btns[i].closest('.issue');
      if (card) card.addEventListener('click', viaCard(btns[i]));
    }
  }

  function viaCard(btn) {
    return function (e) {
      var t = e.target;
      if (!t || !t.closest || t.closest('a, button, input, label, select, textarea, summary, details, .issuemore')) return;
      if (typeof window.getSelection === 'function' && String(window.getSelection()) !== '') return; // copying text, not opening
      btn.click();
    };
  }

  function toggle(btn, runId, ids) {
    return function () {
      var open = btn.getAttribute('aria-expanded') !== 'true';
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      document.getElementById(btn.getAttribute('aria-controls')).hidden = !open;
      var id = btn.getAttribute('data-issue'), ev = window.CvlScanEvents;
      if (open && ev && runId && id) {
        ev.trackOnce('scan_issue_opened', runId + ':' + id, { crawl_run_id: runId, issue_id: id, rank: ids.indexOf(id) + 1 });
      }
    };
  }

  return { panel: panel, wire: wire, measured: measured };
})();
