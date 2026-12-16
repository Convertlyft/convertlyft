// What a signed-in landing does once the session check answers (Dashboard.jsx): the app's tag learns who is signed in
// (identify.js), and a new Google or GitHub account's first landing sends its one Google Ads Sign-up
// (signup-event.js sendFirstLandingSignup, CVL-617). Its own module so the shell stays inside its 500 lines.
import { browserStorage } from './gate-copy';
import { identifySignedIn } from './identify';
import { takeReportTarget } from './report-prefill';
import { sendFirstLandingSignup } from './signup-event';

/** CVL-561: the SEO reports address the visitor was on when the gate stopped them (report-prefill.js), once. */
function backToReport(store = browserStorage()) {
  const target = takeReportTarget(store);
  if (target && window.location.hash !== target) window.location.hash = target;
}

/** Never throws. No session = nothing is sent. */
export function landedSignedIn(session, { identify = identifySignedIn, firstLanding = sendFirstLandingSignup, returnTo = backToReport } = {}) {
  identify(session);
  if (session) { firstLanding(); returnTo(); }
}
