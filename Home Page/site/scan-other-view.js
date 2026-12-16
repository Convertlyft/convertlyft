/* CVL-580 (owner Q28, 2026-10-29): /seo-audit?scan=ID and /webmcp?scan=ID are two views of ONE scan. Once that
   scan is done and its result is on screen, the page's #scanOther card links to the other view of the same id.
   It carries the scan id and the visit's utm_* parameters, nothing else, and never starts a scan. A scan that
   stopped, came back empty or is still running shows no card (seo-audit.js sets #mDot to "dot done" only when it
   finished, and shows #result only when there is a result to read). */
(function () {
  var OTHER = { '/seo-audit': '/webmcp', '/webmcp': '/seo-audit' };
  var ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var here = location.pathname.replace(/\.html$/, '').replace(/\/$/, '');
  var to = OTHER[here];
  var card = document.getElementById('scanOther');
  var link = document.getElementById('scanOtherLink');
  if (!to || !card || !link) return;

  // utm_* as the visit arrived (seo-audit.js rewrites the address bar to ?scan= once a scan has an id).
  var utm = [];
  function keepUtm(search) {
    new URLSearchParams(search).forEach(function (v, k) {
      if (/^utm_[a-z_]+$/i.test(k) && !utm.some(function (u) { return u[0] === k; })) utm.push([k, v]);
    });
  }
  keepUtm(location.search);

  function href() {
    var id = new URLSearchParams(location.search).get('scan');
    if (!id || !ID.test(id)) return null;
    keepUtm(location.search);
    var q = new URLSearchParams();
    q.set('scan', id);
    utm.forEach(function (u) { q.set(u[0], u[1]); });
    return to + '?' + q.toString();
  }

  function done() {
    var dot = document.getElementById('mDot');
    var result = document.getElementById('result');
    return Boolean(dot && /\bdone\b/.test(dot.className) && result && !result.classList.contains('hidden'));
  }

  function check() {
    var h = done() ? href() : null;
    if (h && link.getAttribute('href') !== h) link.setAttribute('href', h);
    // Only a real change touches the class: an unchanged write still notifies the observer below, and would loop.
    if (card.classList.contains('hidden') === Boolean(h)) card.classList.toggle('hidden', !h);
  }

  check();
  new MutationObserver(check).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
})();
