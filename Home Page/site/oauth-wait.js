/*
 * THE SIGN-IN BUTTONS SAY THEY HEARD THE PRESS (GRW-3).
 *
 * The provider redirect takes about 5–6 seconds. With nothing on screen, people
 * pressed again (2 people, 6 dead clicks on Continue with GitHub). On the first
 * press the button says "Opening Google…" (or the same for the other door) with
 * a small spinner, is marked aria-busy and aria-disabled, and the words go to a
 * status region so a screen reader says them. Every later press of either door
 * does nothing. aria-disabled, not `disabled`: the button keeps focus, and the
 * submission already under way is not touched.
 *
 * Left alone: a press made to open a new tab or window (ctrl, cmd, shift or alt
 * held, or not the main button) — this page stays where it is — and a submit
 * something else already cancelled. The door is matched on its path only:
 * seo-audit.js adds ?scan=<id> to it.
 *
 * If the browser shows the page again from its back/forward cache (Back from
 * the provider), the buttons come back as they were. So they do if this page is
 * still showing 10 seconds after the press (CVL-494: the trip to the provider
 * stalled in the browser and the page stayed locked): a new press can try again.
 *
 * The words are owner-words.ts SIGN_IN (docs/GLOSSARY.md D29); this static page
 * cannot import the module, so apps/web/tests/oauth-opening.test.ts pins them.
 */
(function () {
  var WORDS = {
    '/api/auth/google/start': 'Opening Google…',
    '/api/auth/github/start': 'Opening GitHub…',
  };
  var open = null; // { button, label, was, spin, timer }
  var STALL_MS = 10000;
  var newTab = null; // the button last pressed with a key that opens a new tab or window

  // In the page, empty, from load: a region filled in the same tick it is added is often not announced.
  var live = document.createElement('span');
  live.className = 'sr-only';
  live.setAttribute('role', 'status');
  document.body.appendChild(live);

  function lastText(el) {
    for (var n = el.lastChild; n; n = n.previousSibling) if (n.nodeType === 3 && n.data.trim()) return n;
    return null;
  }

  function pathOf(form) {
    var action = form && form.getAttribute && form.getAttribute('action');
    if (!action) return null;
    try { return new URL(action, window.location.href).pathname; } catch (e) { return null; }
  }

  // CRO-1 (review #2): a press that goes on to the provider is a funnel step, sent by our own tag. Only the door
  // rides (the tag adds the page): no address, nothing personal. The tag sends with keepalive, so the event outlives
  // the page; with no tag here (blocked, or not loaded yet) the press goes through all the same.
  function counted(path) {
    var tag = window.convertlyft;
    if (!tag || typeof tag.track !== 'function') return;
    try { tag.track('signup_door_pressed', { door: path.split('/')[3] }); } catch (e) { /* the tag never throws into a page; neither do we */ }
  }

  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('button');
    newTab = b && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) ? b : null;
  }, true);

  document.addEventListener('submit', function (e) {
    var form = e.target;
    var path = pathOf(form);
    var words = path && WORDS[path];
    if (!words || e.defaultPrevented) return;
    if (open) { e.preventDefault(); return; }
    var button = form.querySelector('button');
    var label = button && lastText(button);
    if (!label) return;
    counted(path);
    if (newTab === button) { newTab = null; return; }
    var spin = document.createElement('span');
    spin.className = 'btn-spin';
    spin.setAttribute('aria-hidden', 'true');
    button.insertBefore(spin, label);
    open = { button: button, label: label, was: label.data, spin: spin, timer: setTimeout(restore, STALL_MS) };
    label.data = words;
    button.classList.add('is-opening');
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-disabled', 'true');
    live.textContent = words;
  });

  function restore() {
    if (!open) return;
    clearTimeout(open.timer);
    open.label.data = open.was;
    open.spin.remove();
    open.button.classList.remove('is-opening');
    open.button.removeAttribute('aria-busy');
    open.button.removeAttribute('aria-disabled');
    open = null;
    live.textContent = '';
  }

  window.addEventListener('pageshow', function (e) {
    if (e.persisted) restore();
  });
})();
