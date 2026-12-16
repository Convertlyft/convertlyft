import * as React from 'react';
import PropTypes from 'prop-types';
import CssBaseline from '@mui/material/CssBaseline';
import AppTheme from '../../shared-theme/AppTheme';
import Button from '@mui/material/Button';
import SignInGate from './SignInGate';
import GateFrame, { Notice, ctaSx } from './GateFrame';
import { LOAD_FAILED, LoadBoundary, lazyRoom } from '../internals/lazyRoom';
import { activeRecoveryToken, deadResetLinkOf, recoveryTokenOf } from '../internals/auth-forms';
import { browserStorage } from '../internals/gate-copy';
import { rememberReportTarget } from '../internals/report-prefill';
import { PENDING_BRIEF_INVITE, PENDING_WRITER_BRIEF } from '../internals/brief-invite-park';

// Writer invites (CVL-388 S28-b) load only when their link is opened: kept out of /app's first download, drawn
// through `later` below like every page here (the empty frame while it arrives, Retry if it does not).
const BriefInvitePage = lazyRoom(() => import('./BriefInvitePage'));
// The writer's brief comes in as `writerBrief`, a lazy component Dashboard.jsx makes. It draws signed in, so only
// behind the dashboard; imported from here (in /app's first download) its seo-room code was split out of the
// dashboard chunk into chunks of their own, +4.6 KB of signed-in JS (scripts/ci/bundle-budget.mjs).

/** Prod builds only (Dashboard.jsx AUTH_GATE): without the gate, the writer's brief draws with no session (the stills harness). */
const GATED = import.meta.env.VITE_AUTH_GATE === '1';

// CVL-693: an invite and the password pages open from a link or one press, so each is its own chunk and
// /app's first download (scripts/ci/bundle-budget.mjs) is the sign-in page's. While one arrives, the empty
// frame it draws in; if it does not arrive, that frame says so with Retry (#1872 review), never a blank page.
// The two pages a token opens (the confirm-email link's, the reset link's) load as background loads: their
// token has already left the address bar and lives only in memory (auth.js, auth-forms.js), so the C3 guard
// must never reload the tab for them (shell/chunk-intent.js). They retry in place, token and all.
const InvitePage = lazyRoom(() => import('./AcceptInvite'), { name: 'InvitePage' });
const ForgotPassword = lazyRoom(() => import('./PasswordReset'), { name: 'ForgotPassword' });
const ChoosePassword = lazyRoom(() => import('./PasswordReset'), { kind: 'prefetch', name: 'ChoosePassword' });
const SetNewPassword = lazyRoom(() => import('./PasswordReset'), { kind: 'prefetch', name: 'SetNewPassword' });
// CVL-567: the free scan email's link to a free account; its token, like the confirm link's, lives only in memory.
const ScanAccount = lazyRoom(() => import('./ScanAccount'), { kind: 'prefetch', name: 'ScanAccount' });
const loadFailed = (retry) => (
  <GateFrame>
    <Notice>{LOAD_FAILED.page}</Notice>
    <Button variant="contained" fullWidth onClick={retry} sx={ctaSx}>
      {LOAD_FAILED.retry}
    </Button>
  </GateFrame>
);
const later = (page) => (
  <LoadBoundary failed={loadFailed}>
    <React.Suspense fallback={<GateFrame />}>{page}</React.Suspense>
  </LoadBoundary>
);

/**
 * Whether the gate screen shows even over a signed-in session: an invite link
 * (Join, or a different account), a password reset link (code review
 * 2026-09-15 — someone still signed in who clicked the reset email used to land
 * on the normal dashboard with no way to set the new password), a DEAD reset
 * link (app audit 2026-09-30 — GoTrue's otp_expired fragment became a page
 * name and a Home skeleton that never loads), or Forgot password itself, where
 * a link that died on save sends them.
 */
export function gateOverridesSession(route, hash) {
  return (
    inviteTokenOf(route) !== null ||
    briefInviteTokenOf(route) !== null ||
    writerBriefIdOf(route) !== null ||
    recoveryTokenOf(hash) !== null ||
    activeRecoveryToken() !== null ||
    deadResetLinkOf(hash) ||
    route?.page === 'forgot'
  );
}

/** The token an `#/invite/<token>` route carries, or null for any other page. */
export function inviteTokenOf(route) {
  const page = typeof route?.page === 'string' ? route.page : '';
  return page.startsWith('invite/') ? page.slice('invite/'.length) || null : null;
}

/**
 * CVL-388 S28-b: a writer's invite (`#/brief-invite/<token>`) and the one brief it opens (`#/writer-brief/<id>`).
 * Both draw here, in front of the dashboard, signed in or not: a writer has no seat on the site, so the dashboard
 * itself (which needs one) is never where they land.
 */
export function briefInviteTokenOf(route) {
  const page = typeof route?.page === 'string' ? route.page : '';
  return page.startsWith('brief-invite/') ? page.slice('brief-invite/'.length) || null : null;
}
export function writerBriefIdOf(route) {
  const page = typeof route?.page === 'string' ? route.page : '';
  return page.startsWith('writer-brief/') ? page.slice('writer-brief/'.length) || null : null;
}

const take = (key) => {
  try {
    const v = sessionStorage.getItem(key);
    sessionStorage.removeItem(key); // one return only: a dead invite never pulls every later visit back
    return v;
  } catch { return null; } // storage off: nothing parked
};

/**
 * CVL-479: a writer who left an invite, or their one brief (#1839 review), to sign in with Google or GitHub comes back
 * to /app/: back to it, once. Already on an invite or a brief, they stay where they are.
 */
export function useParkedBriefInvite(session, route) {
  React.useEffect(() => {
    if (!session) return;
    const invite = take(PENDING_BRIEF_INVITE);
    const brief = take(PENDING_WRITER_BRIEF);
    if (briefInviteTokenOf(route) || writerBriefIdOf(route)) return;
    if (invite) window.location.hash = `#/brief-invite/${encodeURIComponent(invite)}`;
    else if (brief) window.location.hash = `#/writer-brief/${encodeURIComponent(brief)}`;
  }, [session, route]);
}

// THE SCREEN IN FRONT OF THE DASHBOARD — sign in, sign up, forgot or set a
// password, or an invite. Every one draws in the same frame (GateFrame.jsx).
//
// THE GATE IS LIGHT (owner, 2026-10-14: "the whole journey is white"). It
// arrives from a light-only marketing site, so it stays light whatever the OS
// says; the dashboard behind it keeps its dark scheme. History: it
// FOLLOWED THE COLOUR SCHEME (app audit 2026-09-30). It was forced
// light after a system-dark browser rendered it black (2026-09-02); the
// dashboard now ships a tuned dark scheme and the skeleton before the gate
// already follows it, so forcing light meant two full-screen flips for a
// dark-OS owner. The gate's filled button reads primary.contrastText in dark
// (GateFrame.jsx ctaSx). #/signup is the same page in its sign-up mode.
//
// THE ADDRESS TRAVELS IN MEMORY. "Forgot password?" hands the typed address up
// here before the route changes, so Forgot password starts with it filled in;
// it is never put in the URL.
//
// THE INVITE PAGE (TEAM-INVITES S5) lives here too, and is shown signed in OR
// out. It moved out of Dashboard.jsx with the gate so that file stays inside
// its line budget (apps/web/tests/polish-guard.test.ts).
export default function GateScreen({ route, auth, onSignOut, writerBrief: WriterBrief = null, ...props }) {
  const [carried, setCarried] = React.useState('');
  const invite = inviteTokenOf(route);
  const hash = typeof window === 'undefined' ? '' : window.location.hash;
  // CVL-561: stopped here signed out on SEO reports' address link: kept for the landing after sign-in.
  React.useEffect(() => { if (!auth.session) rememberReportTarget(hash, browserStorage()); }, [hash, auth.session]);
  // S7: the reset email lands on /app/ with Supabase's recovery fragment; H1
  // takes the token out of the address bar on first read.
  const recovery = activeRecoveryToken();
  const sessionEmail = auth.session?.email ?? '';
  // #1839 review: signed out on the writer's brief, it waits here while they sign in (Google and GitHub return to /app/).
  const parkBrief = !auth.session ? writerBriefIdOf(route) : null;
  React.useEffect(() => {
    if (parkBrief) try { sessionStorage.setItem(PENDING_WRITER_BRIEF, parkBrief); } catch { /* private mode: the link still works */ }
  }, [parkBrief]);
  let screen;
  // The emailed confirmation link (/api/auth/verify redirects with its token):
  // the person chooses their password, which is what confirms the email.
  if (auth.verify) {
    screen = later(<ChoosePassword token={auth.verify} />);
  } else if (auth.scanAccount) {
    // CVL-567: the free scan email's link to a free account.
    screen = later(<ScanAccount token={auth.scanAccount} />);
  } else if (invite) {
    screen = later(<InvitePage token={invite} session={auth.session} params={route.params} onSignOut={onSignOut} />);
  } else if (briefInviteTokenOf(route)) {
    screen = later(<BriefInvitePage token={briefInviteTokenOf(route)} session={auth.session} onSignOut={onSignOut} />);
  } else if (writerBriefIdOf(route) && WriterBrief && (auth.session || !GATED)) {
    screen = later(<WriterBrief briefId={writerBriefIdOf(route)} signedInAs={auth.session?.email ?? null} onSignOut={onSignOut} />);
  } else if (recovery) {
    screen = later(<SetNewPassword token={recovery} />);
  } else if (deadResetLinkOf(hash)) {
    screen = later(<ForgotPassword key="dead-link" deadLink initialEmail={sessionEmail} />);
  } else if (route.page === 'forgot') {
    screen = later(<ForgotPassword key="forgot" initialEmail={carried || sessionEmail} />);
  } else {
    screen = (
      <SignInGate
        mode={route.page === 'signup' ? 'signup' : 'signin'}
        error={auth.error}
        seen={auth.seen}
        verified={auth.verified}
        initialEmail={carried}
        onCarry={setCarried}
      />
    );
  }
  return (
    <AppTheme {...props} forceLight>
      <CssBaseline enableColorScheme />
      {screen}
    </AppTheme>
  );
}

GateScreen.propTypes = {
  auth: PropTypes.shape({
    error: PropTypes.string,
    seen: PropTypes.string,
    verified: PropTypes.string,
    verify: PropTypes.string,
    scanAccount: PropTypes.string,
    session: PropTypes.object,
  }).isRequired,
  onSignOut: PropTypes.func,
  route: PropTypes.shape({ page: PropTypes.string, params: PropTypes.object }).isRequired,
  writerBrief: PropTypes.elementType,
};
