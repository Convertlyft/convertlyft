// /pricing under PRICING_V2: moves the hero card with the visits slider. Every number is read from
// the page's own #v2-ladder JSON (rendered from pricing-v2.ts); the table already shows them all.
(function () {
  var data = JSON.parse(document.getElementById('v2-ladder').textContent);
  var steps = data.steps;
  var w = data.words;
  var yearly = false;
  var el = function (id) { return document.getElementById(id); };
  var fmt = function (n) { return n.toLocaleString('en-US'); };
  var esc = function (s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; };
  var rows = function (s) {
    // V7: the glossary's words, from the page's own data block (pricing-page-v2.mjs). D27: label: value, no fix drafts.
    var kw = fmt(s.keywordsTracked) + ' ' + w.keywordsUnit + ' (' + (s.keywordsCadence === 'weekly' ? w.checkedWeekly : w.checkedDaily) + ')';
    return [[w.pagesScanned, fmt(s.pagesPerMonth) + ' ' + w.aMonth], [w.keywordsTracked, kw], [w.pagePlans, fmt(s.pagePlans) + ' ' + w.aMonth],
      [w.competitorsWatched, fmt(s.competitorsWatched) + ' (' + w.checkedMonthly + ')']] // grill Q7
      .map(function (r) { return '<div><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>'; }).join('');
  };
  function render() {
    var i = Number(el('v2-step').value);
    var s = steps[i];
    var trs = document.querySelectorAll('#ladder tbody tr');
    for (var k = 0; k < trs.length; k++) trs[k].classList.toggle('on', k === i);
    if (!s) {
      var top = steps[steps.length - 1].visits;
      el('v2-visits').innerHTML = 'More than ' + fmt(top) + ' <small>visits a month</small>';
      // CVL-592: with extra visits on, the server writes their words in #v2-above (pricing-page-v2.mjs): the top step's
      // price, plus extra visits per 1,000 (monthly billing only), not an email.
      var above = el('v2-above');
      pro(true, !!above); // CVL-787 D1: "Talk to us" is still Pro, but the trial line is about the sign-up
      if (above) {
        var t = steps[steps.length - 1];
        el('v2-price').innerHTML = '$' + fmt(t.priceUsdMonthly) + ' <small>/ month</small>';
        el('v2-rate').textContent = yearly ? above.getAttribute('data-yearly') : above.textContent;
        el('v2-cta').textContent = 'Start free';
        el('v2-cta').href = '/start';
        el('v2-free').hidden = true;
        el('v2-allow').innerHTML = rows(t);
        return;
      }
      el('v2-price').textContent = w.talkToUs;
      el('v2-rate').textContent = 'Every feature, with amounts set to fit your traffic.';
      el('v2-cta').textContent = 'Talk to us';
      el('v2-cta').href = 'mailto:' + data.talkTo;
      el('v2-free').hidden = true;
      el('v2-allow').innerHTML = '<div><dt>Everything, sized to your traffic</dt><dd>' + esc(data.talkTo) + '</dd></div>';
      return;
    }
    el('v2-visits').innerHTML = fmt(s.visits) + ' <small>visits a month</small>';
    pro(s.priceUsdMonthly > 0, s.priceUsdMonthly > 0);
    if (s.priceUsdMonthly === 0) {
      el('v2-price').innerHTML = 'Free <small>forever, no card</small>';
      el('v2-rate').textContent = 'Every feature, smaller amounts. Recordings on every plan.';
      el('v2-cta').textContent = 'Start free';
    } else {
      var p = yearly ? s.priceUsdYearly : s.priceUsdMonthly;
      // Yearly: the twelve monthly payments struck out beside the yearly price (design review 2026-10-16).
      var was = yearly ? '<s><span class="sr-only">instead of </span>$' + fmt(s.priceUsdMonthly * 12) + '</s>' : '';
      el('v2-price').innerHTML = was + '$' + fmt(p) + ' <small>/ ' + (yearly ? 'year' : 'month') + '</small>';
      el('v2-rate').textContent = yearly ? '2 months free' : ''; // D27: no per-visit price
      el('v2-cta').textContent = 'Start free'; // CVL-787 VS4: the one primary button says "Start free" on every step
    }
    el('v2-cta').href = '/start';
    el('v2-free').hidden = s.priceUsdMonthly === 0;
    el('v2-allow').innerHTML = rows(s);
  }
  // CVL-787 D1: "Pro" and its tags only on a paid step; the trial line only where the button opens the sign-up.
  function pro(name, trial) {
    el('v2-name').hidden = !name;
    if (el('v2-trial')) el('v2-trial').hidden = !trial;
  }
  function bill(y) {
    yearly = y;
    el('v2-monthly').setAttribute('aria-pressed', String(!y));
    el('v2-yearly').setAttribute('aria-pressed', String(y));
    render();
  }
  el('v2-step').addEventListener('input', render);
  // CVL-761 (cro-sitewide-1103 fix 5): the numbers under the dial, the table's rows and the price are what people tap.
  // A number is a button for its step; a row sets its step (a row's place is its step) and brings the dial back into
  // view; the price opens the same sign-up as the button under it. A link in a row stays a link.
  function pick(i) { el('v2-step').value = String(i); render(); }
  var ticks = document.querySelectorAll('.v2-ticks button[data-step]');
  for (var t = 0; t < ticks.length; t++) ticks[t].addEventListener('click', function () { pick(Number(this.getAttribute('data-step'))); });
  var ladder = document.querySelectorAll('#ladder tbody tr');
  for (var r = 0; r < ladder.length; r++) (function (i) {
    ladder[i].addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('a, button')) return;
      if (window.getSelection && String(window.getSelection())) return; // selecting a figure to copy is not a pick (review #2108)
      pick(i);
      var dial = document.querySelector('.v2-dial');
      if (dial) dial.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
  })(r);
  el('v2-price').addEventListener('click', function () { el('v2-cta').click(); });
  el('v2-monthly').addEventListener('click', function () { bill(false); });
  el('v2-yearly').addEventListener('click', function () { bill(true); });
})();
