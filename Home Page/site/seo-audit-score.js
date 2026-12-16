/**
 * THE FREE SCAN'S SCORE (S33), and since CVL-566 (owner "do it all now", 2026-10-29; scan CRO report R5) said big:
 * the crawler's own overall number large, in a colour band whose edges the page states as ours; each pillar with a
 * bar of its own value; and, when the sitemap's count is exact, how many of its pages this score does not cover.
 * [removed when published: a note that named a real site or a private business detail]
 * page computes none. Split out of seo-audit-result.js to keep that file within the repo's 500-line cap.
 *
 * WORDS is owner-words.ts SCAN_SCORE (a static page cannot import it; seo-audit-score.test.ts pins it).
 */
window.CvlScanScore = (function () {
  var $ = function (id) { return document.getElementById(id); };
  var WORDS = {
    bands: 'Our bands: 0–49 weak · 50–79 fair · 80–100 strong',
    gap: 'Score for {opened} of the {listed} pages your sitemap lists · {unscored} pages unscored',
    gapOne: 'Score for {opened} of the {listed} pages your sitemap lists · 1 page unscored',
    firstFixed: 'With the first {n} fixed: {from} → {to} — our audit score, not a traffic or revenue forecast',
    allFixed: 'With all {n} fixed: {from} → {to} — our audit score, not a traffic or revenue forecast',
    oneFixed: 'With it fixed: {from} → {to} — our audit score, not a traffic or revenue forecast',
    walledNote: '{audited} of {opened} pages audited · {walled} answered with a bot check or a rate limit instead of your site, so we could not assess them.',
    walledNoteOne: '{audited} of {opened} pages audited · 1 answered with a bot check or a rate limit instead of your site, so we could not assess it.',
    walledLabel: 'Score of the {audited} pages we could audit',
    walledLabelOne: 'Score of the one page we could audit',
    walledNoteUnknown: '{opened} pages opened · a bot check or a rate limit answered {walled} of the addresses we tried instead of your site, so we could not assess them.',
    walledNoteUnknownOne: '{opened} pages opened · a bot check or a rate limit answered 1 of the addresses we tried instead of your site, so we could not assess it.',
    walledLabelUnknown: 'Score of the pages we could audit',
    errorNote: '{audited} of {opened} pages audited · {nonOk} answered with an error page (a 404, a server error or another error status), so we did not assess them.',
    errorNoteOne: '{audited} of {opened} pages audited · 1 answered with an error page (a 404, a server error or another error status), so we did not assess it.',
    walledErrorNote: '{audited} of {opened} pages audited · {walled} answered with a bot check or a rate limit instead of your site and {nonOk} with an error page, so we could not assess them.',
    measured: 'Measured: {ran} of {total} checks',
    fullAudit: 'Run the full audit',
  };
  /** CVL-599: the pages opened, and of them those a bot check or a rate limit answered (the crawler's
   *  notAssessedOpened): only the rest were audited, and the score is theirs. `notAssessed` counts every address
   *  (a bodyless 429 was never opened), so it is never subtracted: without notAssessedOpened, `known` is false and
   *  nothing is counted out (fail closed). CVL-775: nonOkOpened, the opened pages that answered outside 2xx with a
   *  body (walls not counted), is subtracted too; absent (runs before sp#285) it is 0, and with walls of no count
   *  nothing is. */
  function walls(s) {
    var na = s.notAssessed || {}, opened = Number(s.pagesOpened) || 0;
    var any = (Number(na.botProtection) || 0) + (Number(na.rateLimit) || 0);
    var known = Number.isInteger(s.notAssessedOpened) && s.notAssessedOpened >= 0;
    var walled = known ? Math.min(opened, s.notAssessedOpened) : 0;
    var nonOk = (known || !any) && Number.isInteger(s.nonOkOpened) && s.nonOkOpened > 0 ? Math.min(opened - walled, s.nonOkOpened) : 0;
    return { opened: opened, walled: walled, nonOk: nonOk, audited: opened - walled - nonOk, known: known, any: any };
  }
  /** The result's lead line when pages were walled, or null (the page's own line then stands). */
  function note(s) {
    var w = walls(s), one = w.walled === 1;
    if (w.walled && w.nonOk) {
      return WORDS.walledErrorNote.replace('{audited}', String(w.audited)).replace('{opened}', String(w.opened))
        .replace('{walled}', String(w.walled)).replace('{nonOk}', String(w.nonOk));
    }
    if (w.nonOk) {
      return (w.nonOk === 1 ? WORDS.errorNoteOne : WORDS.errorNote).replace('{audited}', String(w.audited))
        .replace('{opened}', String(w.opened)).replace('{nonOk}', String(w.nonOk));
    }
    if (w.walled) {
      return (one ? WORDS.walledNoteOne : WORDS.walledNote).replace('{audited}', String(w.audited))
        .replace('{opened}', String(w.opened)).replace('{walled}', String(w.walled));
    }
    if (w.known || !w.any) return null;
    return (w.any === 1 ? WORDS.walledNoteUnknownOne : WORDS.walledNoteUnknown).replace('{opened}', String(w.opened)).replace('{walled}', String(w.any));
  }
  /** The bands' lower edges, as WORDS.bands says them. */
  function band(n) { return n < 50 ? 'weak' : n < 80 ? 'fair' : 'strong'; }

  function span(cls, words) {
    var el = document.createElement('span'); el.className = cls; el.textContent = words;
    return el;
  }

  /** Overall, weakest and the four pillars, labelled with how many pages they are the score of. Returns whether
   *  there was a score to show. */
  function render(s) {
    var sc = s.score;
    var w = walls(s), n = w.audited;
    if (!sc || !sc.overall || n === 0) { $('scoreBlock').classList.add('hidden'); return false; }
    var unknown = !w.known && w.any > 0;
    $('scoreLabel').textContent = unknown ? WORDS.walledLabelUnknown : w.walled || w.nonOk
      ? (n === 1 ? WORDS.walledLabelOne : WORDS.walledLabel.replace('{audited}', String(n)))
      : n === 1 ? 'Score of the one page we reached' : 'Score of the first ' + n + ' pages we reached';
    // "72 — weakest: Index 41": the 72 big and banded. A Partial or Not assessed score has no number, so no band.
    var o = $('scoreOverall'), m = /^(\d+)( — .*)$/.exec(sc.overall.display || '');
    o.innerHTML = '';
    if (m) {
      o.appendChild(span('scorebig ' + band(Number(m[1])), m[1]));
      o.appendChild(span('scorerest', m[2]));
    } else o.textContent = sc.overall.display;
    $('scoreBands').classList.toggle('hidden', !m);
    $('scoreBands').textContent = WORDS.bands;

    // CVL-793 Q2 (owner "Go B"): the crawler's count of the checks the scan ran (score.overall.measured), and, when one
    // did not run, the full audit (Orch: /start). A crawler that sends no count, 0 of 0, or a Not assessed score (it
    // measured nothing; the Lead's review of PR 2303): no line.
    var me = sc.overall.measured, mEl = $('scoreMeasured');
    var counted = !!me && typeof me.ran === 'number' && typeof me.total === 'number' && me.total > 0
      && sc.overall.state !== 'not-assessed';
    mEl.innerHTML = '';
    if (counted) {
      mEl.appendChild(document.createTextNode(WORDS.measured.replace('{ran}', String(me.ran)).replace('{total}', String(me.total))));
      if (me.ran < me.total) {
        var full = document.createElement('a');
        full.href = '/start';
        full.textContent = WORDS.fullAudit;
        mEl.appendChild(document.createTextNode(' · '));
        mEl.appendChild(full);
      }
    }
    mEl.classList.toggle('hidden', !counted);

    // CVL-606 (owner 2026-10-31): the crawler's own re-run with the first to-dos fixed (score.withFirstFixed:
    // computeScore with them cleared). Only its number and ours; none when either is not a number.
    var wf = sc.withFirstFixed, to = wf && wf.n > 0 && /^(\d+) — /.exec((wf.overall && wf.overall.display) || ''), fixed = '';
    if (m && to) {
      var all = wf.n === (sc.fixFirst || []).length;
      fixed = (all ? (wf.n === 1 ? WORDS.oneFixed : WORDS.allFixed) : WORDS.firstFixed)
        .replace('{n}', String(wf.n)).replace('{from}', m[1]).replace('{to}', to[1]);
    }
    $('scoreFixed').textContent = fixed;
    $('scoreFixed').classList.toggle('hidden', !fixed);

    var ul = $('pillars');
    ul.innerHTML = '';
    for (var i = 0; i < (sc.pillars || []).length; i++) {
      var p = sc.pillars[i], li = document.createElement('li');
      li.textContent = p.label + ': ' + p.display;
      if (p.state === 'scored' && typeof p.value === 'number') {
        var bar = span('pbar', ''), fill = span('pfill ' + band(Math.round(p.value)), '');
        fill.style.width = Math.max(0, Math.min(100, p.value)) + '%';
        bar.appendChild(fill); li.appendChild(bar);
      }
      ul.appendChild(li);
    }

    // The gap, only from an exact sitemap count: never "your score will drop", only what it does not cover.
    var listed = Number(s.sitemapDeclared) || 0, gap = '';
    if (!unknown && listed > n && s.sitemapDeclaredIsLowerBound !== true) {
      gap = (listed - n === 1 ? WORDS.gapOne : WORDS.gap).replace('{opened}', String(n)).replace('{listed}', listed.toLocaleString('en-US'))
        .replace('{unscored}', (listed - n).toLocaleString('en-US'));
    }
    $('scoreGap').textContent = gap;
    $('scoreGap').classList.toggle('hidden', !gap);
    $('scoreBlock').classList.remove('hidden');
    return true;
  }

  // CVL-765: walls() too, so the wall, the phone bar and the finished lines count the audited pages as this does.
  return { render: render, note: note, walls: walls };
})();
