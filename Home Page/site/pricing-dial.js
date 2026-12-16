// Fills the dial's bars up to the chosen step. pricing-v2.js owns the price; this only paints.
(function () {
  var range = document.getElementById('v2-step');
  var ticks = document.querySelectorAll('.v2-ticks button');
  function paint() {
    ticks.forEach(function (b, i) {
      b.classList.toggle('on', i <= Number(range.value));
      b.setAttribute('aria-pressed', String(i === Number(range.value)));
    });
  }
  range.addEventListener('input', paint);
  // pricing-v2.js sets the value without an input event when a bar or a table row is pressed
  document.addEventListener('click', function (e) {
    if (e.target.closest('.v2-ticks, #ladder')) setTimeout(paint);
  });
  paint();

  // Free strip: the email field opens ready to type.
  var email = document.querySelector('.free-email');
  email.addEventListener('toggle', function () { if (email.open) email.querySelector('input').focus(); });

  // A pending free scan rides along, the same way /start carries it.
  var scan = null;
  try { scan = localStorage.getItem('cvl_scan_id'); } catch (e) {}
  if (scan && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(scan)) {
    document.querySelectorAll('.free-doors form').forEach(function (f) {
      f.setAttribute('action', f.getAttribute('action') + '?scan=' + encodeURIComponent(scan));
    });
    var carry = document.createElement('input');
    carry.type = 'hidden'; carry.name = 'scan'; carry.value = scan;
    email.querySelector('form').appendChild(carry);
  }
})();

// The Free strip's one figure: /pricing is rendered per request, so the page reads it; no figure, no line.
(function () {
  var line = document.getElementById('v2-stat');
  if (!line) return;
  fetch('/api/public/platform-stats').then(function (r) { return r.ok ? r.json() : null; }).then(function (stats) {
    var shown = stats && stats.websites && String(stats.websites.display);
    if (!shown || !/^[1-9]\d{0,2}(,\d{3})*\+$/.test(shown)) return; // CVL-820: "223+", "1,234+" (scripts/platform-stats-line.mjs DISPLAY)
    line.querySelector('[data-stat]').textContent = shown;
    // CVL-803: when the figure was read (the response's updated_at), in home's words (home.js), never "hourly": a CDN
    // may hand out a copy up to a day old. No time, no time claim.
    var m = /^(\d{4}-(\d{2})-(\d{2}))T(\d{2}:\d{2})Z$/.exec(String(stats.updated_at || ''));
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var at = line.querySelector('[data-stat-time]');
    if (m && MONTHS[m[2] - 1] && at) {
      at.textContent = ' ' + (m[1] === new Date().toISOString().slice(0, 10) ? 'Updated ' + m[4] + ' UTC' : 'Updated ' + Number(m[3]) + ' ' + MONTHS[m[2] - 1] + ', ' + m[4] + ' UTC');
    }
  }).catch(function () {});
})();
