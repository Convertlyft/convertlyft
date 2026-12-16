// CVL-993 (GRW-35 S5): the /conversion-rate-calculator page. The visitor's own numbers in, the math shown out; it runs
// in the browser and sends nothing. Rate = sales or enquiries ÷ visits (GA4's session key event rate is the same division);
// one in N = visits ÷ results; value of a visit = results × value of one ÷ visits.
var CVL_CVR = function (visits, results, value) {
  var ok = function (n) { return typeof n === 'number' && isFinite(n) && n >= 0; };
  var out = { rate: null, oneIn: null, perVisit: null };
  if (!ok(visits) || !ok(results) || visits === 0) return out;
  out.rate = results / visits;
  if (results > 0) out.oneIn = visits / results;
  if (ok(value)) out.perVisit = (results * value) / visits;
  return out;
};

(function () {
  if (typeof document === 'undefined') return;
  var $ = function (id) { return document.getElementById(id); };
  var form = $('cvrForm');
  if (!form) return;
  var num = function (id) { var v = $(id).value.replace(/[,\s]/g, ''); return v === '' ? NaN : Number(v); };
  var whole = function (n) { return (Math.round(n * 10) / 10).toLocaleString('en-US'); };
  var pct = function (n) { return (Math.round(n * 10000) / 100).toLocaleString('en-US') + '%'; };
  var money = function (n) { return (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  function show() {
    var visits = num('cvrVisits'), results = num('cvrResults');
    var r = CVL_CVR(visits, results, num('cvrValue'));
    $('cvrRate').textContent = r.rate === null ? '—' : pct(r.rate);
    $('cvrOneIn').textContent = r.oneIn === null ? '—' : whole(r.oneIn) + ' visits';
    $('cvrPerVisit').textContent = r.perVisit === null ? '—' : money(r.perVisit);
    var verdict = '';
    if (r.rate !== null) {
      verdict = results > visits ? 'More sales or enquiries than visits: you are counting every one, not the visits that brought at least one. Both are fair; say which.'
        : results === 0 ? 'None yet from ' + whole(visits) + ' visits. A rate from few visits swings a lot: wait for more before reading it.'
          : whole(results) + ' of ' + whole(visits) + ' visits bought or got in touch: ' + pct(r.rate) + ', about one in ' + whole(r.oneIn) + '.';
    }
    $('cvrVerdict').textContent = verdict;
    return { rate: r.rate, oneInEvery: r.oneIn, valuePerVisit: r.perVisit, verdict: verdict };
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
