/*
 * A SIGNED-IN VISITOR GETS A WAY BACK TO THEIR DASHBOARD (front-end epic slice 5).
 *
 * The dashboard leaves `cvl_boot` in localStorage on this origin while someone
 * is signed in, and deletes it on sign-out (apps/web/src/shell/boot-hint.js:
 * `{ ws }`, a workspace id or null, nothing else). When it is there, the header
 * offers "Open dashboard" → /app in place of "Start free", and hides the
 * "Sign in" button, which would go to the same place. Nothing else on the page
 * changes, and nothing is sent anywhere.
 *
 * The hint is a hint, not proof: a stale one only means the button opens /app,
 * which shows the sign-in screen. An external file, loaded with defer, because
 * every inline script on these pages needs its own CSP hash.
 */
(function () {
  // The marketing site is light only. A dark choice saved while it had a theme
  // toggle is no longer read anywhere; drop it so it does not linger.
  try { window.localStorage.removeItem('theme'); } catch (e) { /* storage blocked */ }

  var hint = null;
  try {
    var raw = window.localStorage.getItem('cvl_boot');
    var parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') hint = parsed;
  } catch (e) {
    hint = null; // private window, blocked site data, or a hint that is not JSON
  }
  if (!hint) return;

  var header = document.querySelector('header');
  if (!header) return;
  var starts = header.querySelectorAll('a[href="/start"]');
  for (var i = 0; i < starts.length; i++) {
    starts[i].setAttribute('href', '/app');
    starts[i].textContent = 'Open dashboard';
  }
  // Sign in is a GET form to /app, not a link (CVL-398: /app answers noindex).
  var signIns = header.querySelectorAll('form.signin');
  for (var j = 0; j < signIns.length; j++) {
    signIns[j].hidden = true;
    if (signIns[j].style) signIns[j].style.display = 'none'; // a nav rule that sets display would beat [hidden]
  }
})();
