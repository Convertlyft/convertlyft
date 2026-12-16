
  // An old ?site=… link lands on /start and is ignored: the field it filled went with "After signup" (CVL-920 Q7b).
  // S34 — a visitor who ran the free scan arrives as /start?scan=<run id>
  // (seo-audit.html), or comes back later with the stored copy. Both provider
  // doors carry it to /api/auth/<provider>/start, which parks it for the
  // callback to store on the signup and claim. Only a run-id-shaped value rides.
  var scan = new URLSearchParams(location.search).get('scan');
  if (!scan) { try { scan = localStorage.getItem('cvl_scan_id'); } catch (e) { scan = null; } }
  if (!(scan && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(scan))) scan = null;
  if (scan) {
    document.querySelectorAll('.start-oauth form').forEach(function (f) {
      f.setAttribute('action', f.getAttribute('action') + '?scan=' + encodeURIComponent(scan));
    });
  }
  // CVL-872 S4a (owner Q3 = A): sent here by a scan's door (?scan=, not the stored copy), the page says what signing up keeps.
  if (scan && scan === new URLSearchParams(location.search).get('scan')) document.getElementById('scanLine').hidden = false;
  // The account is created by the app's own sign-up page (email + password,
  // then a verification link). This form is the door to it, not a second
  // sign-up. It is a plain GET form whose action is /app/#/signup: the browser
  // itself goes to /app/?email=<address>#/signup (a GET form keeps its action's
  // fragment), so there is no script redirect. The gate drops anything that is
  // not a plain address. A pending scan rides as one more field.
  if (scan) {
    var carry = document.createElement('input');
    carry.type = 'hidden';
    carry.name = 'scan';
    carry.value = scan;
    document.getElementById('signupForm').appendChild(carry);
  }
  // Q35 — a plan picked on /pricing (?plan=&interval=&visits=) is kept for the app, which opens
  // Billing on it after sign-up or sign-in by either door (apps/web internals/plan-pick.js).
  var pq = new URLSearchParams(location.search), plan = pq.get('plan');
  try {
    if (plan === 'pro' || plan === 'scale') localStorage.setItem('cvl_plan_pick', 'plan=' + plan + (/^(month|year)$/.test(pq.get('interval')) ? '&interval=' + pq.get('interval') : '') + (plan === 'scale' && /^[1-9]\d{0,8}$/.test(pq.get('visits')) ? '&visits=' + pq.get('visits') : ''));
    else localStorage.removeItem('cvl_plan_pick');
  } catch (e) { /* not kept: the plan can still be chosen in Billing */ }
