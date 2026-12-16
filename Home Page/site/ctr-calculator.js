// CVL-993 (GRW-35 S5): the /ctr-calculator page. The visitor's own numbers in, the math shown out; it runs in the
// browser and sends nothing. CTR = clicks ÷ impressions (Google Ads' and Search Console's own formula); one click per
// N impressions = impressions ÷ clicks; impressions needed for the clicks you want = clicks wanted ÷ CTR.
var CVL_CTR = function (clicks, impressions, want) {
  var ok = function (n) { return typeof n === 'number' && isFinite(n) && n >= 0; };
  var out = { ctr: null, oneIn: null, need: null };
  // A click is a click on an impression, so more clicks than impressions is a typing slip, not a rate.
  if (!ok(clicks) || !ok(impressions) || impressions === 0 || clicks > impressions) return out;
  out.ctr = clicks / impressions;
  if (clicks > 0) {
    out.oneIn = impressions / clicks;
    if (ok(want) && want > 0) out.need = want / out.ctr;
  }
  return out;
};

(function () {
  if (typeof document === 'undefined') return;
  var $ = function (id) { return document.getElementById(id); };
  var form = $('ctrForm');
  if (!form) return;
  var num = function (id) { var v = $(id).value.replace(/[,\s]/g, ''); return v === '' ? NaN : Number(v); };
  var whole = function (n) { return Math.round(n).toLocaleString('en-US'); };
  var pct = function (n) { return (Math.round(n * 10000) / 100).toLocaleString('en-US') + '%'; };
  function show() {
    var clicks = num('ctrClicks'), impressions = num('ctrImpr'), want = num('ctrWant');
    var r = CVL_CTR(clicks, impressions, want);
    $('ctrOut').textContent = r.ctr === null ? '—' : pct(r.ctr);
    $('ctrOneIn').textContent = r.oneIn === null ? '—' : whole(r.oneIn) + ' impressions';
    $('ctrNeed').textContent = r.need === null ? '—' : whole(r.need);
    var verdict = '';
    if (clicks > impressions) verdict = 'More clicks than impressions: check the two numbers. A click is counted on an impression, so clicks cannot be the larger one.';
    else if (r.ctr !== null) {
      verdict = clicks === 0 ? 'No clicks yet from ' + whole(impressions) + ' impressions.'
        : whole(clicks) + ' clicks from ' + whole(impressions) + ' impressions: ' + pct(r.ctr) + ', one click per ' + whole(r.oneIn) + ' impressions.'
          + (r.need === null ? '' : ' At this rate, ' + whole(want) + ' clicks take about ' + whole(r.need) + ' impressions.');
    }
    $('ctrVerdict').textContent = verdict;
    return { ctr: r.ctr, impressionsPerClick: r.oneIn, impressionsNeeded: r.need, verdict: verdict };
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
