// CVL-993 (GRW-35 S5): the /cpa-calculator page. The visitor's own numbers in, the math shown out; it runs in the
// browser and sends nothing. CPA = ad spend ÷ sales or sign-ups (Google Ads' average CPA); break-even CPA = value of
// one × margin; left from each one = break-even CPA − CPA.
var CVL_CPA = function (spend, results, value, marginPct) {
  var ok = function (n) { return typeof n === 'number' && isFinite(n) && n >= 0; };
  var out = { cpa: null, breakEven: null, profitEach: null };
  if (ok(spend) && ok(results) && results > 0) out.cpa = spend / results;
  if (ok(value) && ok(marginPct) && marginPct > 0 && marginPct <= 100) {
    out.breakEven = value * (marginPct / 100);
    if (out.cpa !== null) out.profitEach = out.breakEven - out.cpa;
  }
  return out;
};

(function () {
  if (typeof document === 'undefined') return;
  var $ = function (id) { return document.getElementById(id); };
  var form = $('cpaForm');
  if (!form) return;
  var num = function (id) { var v = $(id).value.replace(/[,\s]/g, ''); return v === '' ? NaN : Number(v); };
  var money = function (n) { return (n < 0 ? '−' : '') + Math.abs(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  function show() {
    var r = CVL_CPA(num('cpaSpend'), num('cpaResults'), num('cpaValue'), num('cpaMargin'));
    $('cpaOut').textContent = r.cpa === null ? '—' : money(r.cpa);
    $('cpaBe').textContent = r.breakEven === null ? '—' : money(r.breakEven);
    $('cpaProfit').textContent = r.profitEach === null ? '—' : money(r.profitEach);
    var verdict = '';
    if (r.profitEach !== null) {
      verdict = r.profitEach > 0 ? 'Below break-even: each one cost ' + money(r.cpa) + ' to win and left ' + money(r.profitEach) + ' after the ads.'
        : r.profitEach < 0 ? 'Above break-even: each one cost ' + money(r.cpa) + ' to win, ' + money(-r.profitEach) + ' more than the margin it brought.'
          : 'Exactly at break-even: the margin from each one paid for the ads that won it and nothing more.';
    }
    $('cpaVerdict').textContent = verdict;
    return { cpa: r.cpa, breakEvenCpa: r.breakEven, leftFromEachAfterAds: r.profitEach, verdict: verdict };
  }
  form.addEventListener('input', show);
  // The form is a WebMCP tool: a press an agent filled in is answered with what the person sees.
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var out = show();
    if (e.agentInvoked && typeof e.respondWith === 'function') e.respondWith(Promise.resolve(out));
  });
  show();
})();
