// CVL-580 blog: the rail's "On this page" marks the section being read (aria-current="location"). Reads the page's
// own headings only; sends nothing, stores nothing. Without it the rail is a plain list of links.
(function () {
  var links = Array.prototype.slice.call(document.querySelectorAll('.toc-rail a[href^="#"]'));
  var heads = links.map(function (a) { return document.getElementById(a.getAttribute('href').slice(1)); });
  if (!links.length || heads.indexOf(null) !== -1) return;
  var queued = false;
  function mark() {
    queued = false;
    var at = 0;
    // The last heading that has scrolled past the sticky header (with a little room) is the section being read.
    for (var i = 0; i < heads.length; i += 1) if (heads[i].getBoundingClientRect().top <= 120) at = i;
    for (var j = 0; j < links.length; j += 1) {
      if (j === at) links[j].setAttribute('aria-current', 'location');
      else links[j].removeAttribute('aria-current');
    }
  }
  addEventListener('scroll', function () {
    if (!queued) { queued = true; requestAnimationFrame(mark); }
  }, { passive: true });
  addEventListener('hashchange', mark);
  mark();
})();
