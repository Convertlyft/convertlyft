// CVL-927: the /roas-calculator page. The visitor's own numbers in, the math shown out; it runs in the browser and
// sends nothing. ROAS = sales ÷ ad spend (Google Ads' own formula); break-even ROAS = 1 ÷ margin; profit = sales × margin − spend.
var CVL_ROAS = function (spend, sales, marginPct) {
  var ok = function (n) { return typeof n === 'number' && isFinite(n) && n >= 0; };
  var out = { roas: null, breakEven: null, profit: null };
  if (ok(spend) && ok(sales) && spend > 0) out.roas = sales / spend;
  if (ok(marginPct) && marginPct > 0 && marginPct <= 100) {
    out.breakEven = 100 / marginPct;
    if (ok(spend) && ok(sales)) out.profit = sales * (marginPct / 100) - spend;
  }
  return out;
};

(function () {
  if (typeof document === 'undefined') return;
  var $ = function (id) { return document.getElementById(id); };
  var form = $('roasForm');
  if (!form) return;
  var num = function (id) { var v = $(id).value.replace(/[,\s]/g, ''); return v === '' ? NaN : Number(v); };
  var x = function (n) { return (Math.round(n * 100) / 100).toLocaleString('en-US') + '×'; };
  var pct = function (n) { return Math.round(n * 100).toLocaleString('en-US') + '%'; };
  var money = function (n) { return (n < 0 ? '−' : '') + Math.abs(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  function show() {
    var spend = num('roasSpend'), sales = num('roasSales'), margin = num('roasMargin');
    var r = CVL_ROAS(spend, sales, margin);
    $('roasOut').textContent = r.roas === null ? '—' : x(r.roas) + ' (' + pct(r.roas) + ')';
    $('roasBe').textContent = r.breakEven === null ? '—' : x(r.breakEven) + ' (' + pct(r.breakEven) + ')';
    $('roasProfit').textContent = r.profit === null ? '—' : money(r.profit);
    var verdict = '';
    if (r.roas !== null && r.breakEven !== null) {
      verdict = r.roas > r.breakEven ? 'Above break-even: these ads paid for themselves and left ' + money(r.profit) + '.'
        : r.roas < r.breakEven ? 'Below break-even: these ads cost ' + money(-r.profit) + ' more than the margin they brought.'
        : 'Exactly at break-even: the margin from these sales paid for the ads and nothing more.';
    }
    $('roasVerdict').textContent = verdict;
    return { roas: r.roas, breakEvenRoas: r.breakEven, profitAfterAds: r.profit, verdict: verdict };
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
