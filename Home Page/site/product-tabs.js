// Marks the tab for the row in view. SEO sits below this section, so its tab only ever jumps.
(function () {
  var nav = document.querySelector('.ptabs');
  if (!nav || !('IntersectionObserver' in window)) return;
  var tabOf = { 'p-funnels': 'p-funnels', 'p-replays': 'p-replays', 'p-heatmaps': 'p-replays', 'p-stuck': 'p-stuck', 'p-errors': 'p-stuck', 'p-speed': 'p-stuck', 'p-journeys': 'p-journeys', 'p-more': 'p-journeys' };
  var seen = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      nav.querySelectorAll('a').forEach(function (a) {
        var on = a.getAttribute('href') === '#' + tabOf[e.target.id];
        if (on) { a.setAttribute('aria-current', 'true'); nav.scrollLeft = a.offsetLeft - 16; }
        else a.removeAttribute('aria-current');
      });
    });
  }, { rootMargin: '-130px 0px -70% 0px' });
  Object.keys(tabOf).forEach(function (id) { var el = document.getElementById(id); if (el) seen.observe(el); });
})();
