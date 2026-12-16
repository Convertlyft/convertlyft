// Comparison pages (design review 2026-10-16): a "Start free" bar that appears once the reader has
// passed the side-by-side table, and leaves when the page's own closing call to action is in view.
(function () {
  var bar = document.getElementById('stick-cta');
  // CVL-920: a page with no side-by-side table (home, /product, /how-it-works, /developers) names what to pass in the bar's
  // data-after, and ends at its closing band. A page that names neither keeps the bar off, as before.
  var side = document.getElementById('side') || (bar && bar.dataset.after && document.querySelector(bar.dataset.after));
  var end = document.getElementById('start-end') || document.querySelector('section.close');
  if (!bar || !side || !('IntersectionObserver' in window)) return;
  var past = false;
  var atEnd = false;
  var show = function () { bar.hidden = !(past && !atEnd); };
  new IntersectionObserver(function (e) { var r = e[0]; past = !r.isIntersecting && r.boundingClientRect.top < 0; show(); }).observe(side);
  if (end) new IntersectionObserver(function (e) { atEnd = e[0].isIntersecting; show(); }).observe(end);
})();
