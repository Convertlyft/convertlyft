/*
 * THE ≡ MENU AS A REAL BUTTON (CVL-388, owner to-do d7895a21). Every marketing page opens its phone menu with a
 * hidden checkbox and a <label> (CSS only), which still works with no JS. With JS, the label is swapped for a
 * <button aria-expanded aria-controls> that drives the same checkbox, so a screen reader hears a button with its
 * state, and a press changes the page (our own dead-click check counted the label as a click that did nothing).
 */
(function () {
  var labels = document.querySelectorAll('label.nav-btn[for], label.menu-btn[for]');
  Array.prototype.forEach.call(labels, function (label, i) {
    var box = document.getElementById(label.htmlFor);
    var panel = box && box.parentNode.querySelector('.nav-links, .links');
    if (!panel) return;
    if (!panel.id) panel.id = 'site-menu-' + i;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = label.className;
    btn.textContent = label.textContent;
    btn.setAttribute('aria-label', label.getAttribute('aria-label') || 'Menu');
    btn.setAttribute('aria-controls', panel.id);
    var set = function (open) {
      box.checked = open;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    set(box.checked);
    btn.addEventListener('click', function () { set(!box.checked); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && box.checked) { set(false); btn.focus(); }
    });
    label.replaceWith(btn);
  });

  /*
   * CVL-787 A2 (review #2197 M1): an open header group (details.ng) closes on a click outside it, and on Escape, which
   * puts focus back on its name. Without JS it still opens and closes on its name, and opening another closes it
   * (name="site-nav"). Escape is heard first (capture) and stops there, so it closes the group before the ≡ menu.
   */
  document.addEventListener('click', function (e) {
    Array.prototype.forEach.call(document.querySelectorAll('details.ng[open]'), function (d) {
      if (!d.contains(e.target)) d.open = false;
    });
  });
  document.addEventListener('keydown', function (e) {
    var d = e.key === 'Escape' && document.querySelector('details.ng[open]');
    if (!d) return;
    d.open = false;
    d.querySelector('summary').focus();
    e.stopPropagation();
  }, true);
})();

/* CVL-795: the header's <details class="drop"> groups and <details class="nav-toggle"> menu close on a click outside; Escape closes the open group, then the menu, and puts focus back on its name. */
(function () {
  var drops = document.querySelectorAll('.drop');
  var menu = document.querySelector('.nav-toggle');
  if (!menu) return;
  document.addEventListener('click', function (e) {
    Array.prototype.forEach.call(drops, function (d) { if (!d.contains(e.target)) d.open = false; });
    if (!e.target.closest('.nav')) menu.open = false;
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var open = document.querySelector('.drop[open]') || (menu.open && menu);
    if (!open) return;
    open.open = false;
    open.querySelector('summary').focus();
  });
})();
