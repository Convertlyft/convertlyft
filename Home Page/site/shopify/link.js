/*
 * CONVERTLYFT.EXAMPLE/SHOPIFY/LINK (Shopify epic T15, owner ruling D6).
 *
 * "Open full Convertlyft" in the Shopify app opens this page with a one-time
 * token in the URL FRAGMENT, which no server, log or Referer ever sees. This
 * script takes it out of the address bar at once and keeps it in this tab's
 * sessionStorage, never in a query string.
 *
 * Signed out: park the bare path /shopify/link in cvl_oauth_next (the cookie
 * the sign-in page and the provider sign-in callback already follow back) and
 * open the sign-in page. Signed in: name the account, and spend the token on
 * the person's press (POST /api/shopify/link), then open that workspace's
 * dashboard. External file, loaded with defer: an inline script would need its
 * own CSP hash.
 */
(function () {
  var KEY = 'cvl_shopify_link';
  var TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
  var PATH = '/shopify/link';
  var memory = null; // the token, when storage is blocked

  function read() {
    try { return window.sessionStorage.getItem(KEY) || memory; } catch (e) { return memory; }
  }
  function keep(token) {
    memory = token;
    try { window.sessionStorage.setItem(KEY, token); } catch (e) { /* storage blocked: memory only */ }
  }
  function forget() {
    memory = null;
    try { window.sessionStorage.removeItem(KEY); } catch (e) { /* storage blocked */ }
  }
  function el(id) { return document.getElementById(id); }
  function show(id) {
    var states = ['checking', 'confirm', 'expired', 'missing'];
    for (var i = 0; i < states.length; i++) el(states[i]).hidden = states[i] !== id;
  }
  function signIn() {
    document.cookie = 'cvl_oauth_next=' + encodeURIComponent(PATH) + '; Path=/; Max-Age=600; SameSite=Lax; Secure';
    window.location.assign('/app?next=' + encodeURIComponent(PATH));
  }

  // The fragment leaves the address bar before anything else happens.
  var hash = window.location.hash || '';
  if (hash) {
    window.history.replaceState(null, '', PATH);
    var m = /^#token=([^&]*)$/.exec(hash);
    if (m && TOKEN_RE.test(m[1])) keep(m[1]);
  }
  var token = read();
  if (!token || !TOKEN_RE.test(token)) {
    show('missing');
    return;
  }

  var connect = el('connect');
  var failed = el('failed');

  connect.addEventListener('click', function () {
    connect.disabled = true;
    failed.hidden = true;
    window.fetch('/api/shopify/link', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: token }),
    }).then(function (res) {
      if (res.status === 401) return signIn();
      if (res.status === 410) {
        forget();
        return show('expired');
      }
      if (!res.ok) throw new Error(String(res.status));
      return res.json().then(function (body) {
        forget();
        window.location.assign('/app/#/home?ws=' + encodeURIComponent(body.workspaceId));
      });
    }).catch(function () {
      failed.hidden = false;
      connect.disabled = false;
    });
  });

  el('switch').addEventListener('click', function () {
    window.fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
      .catch(function () { /* the sign-in page shows who is signed in either way */ })
      .then(signIn);
  });

  window.fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' }).then(function (res) {
    if (res.status === 401) return signIn();
    if (!res.ok) throw new Error(String(res.status));
    return res.json().then(function (session) {
      // Nobody signed in is a 200 {signed_in: false} (CVL-462 row 27), as a 401 was before: a session that names no
      // account is signed out.
      if (!session || !session.email) return signIn();
      el('email').textContent = session.email;
      show('confirm');
    });
  }).catch(function () {
    // Could not ask who is signed in. Connect still works: the server checks,
    // and sends a signed-out browser to sign in.
    el('email').textContent = 'the account in this browser (we could not check which one just now)';
    show('confirm');
  });
})();
