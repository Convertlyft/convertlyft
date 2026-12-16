import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { visuallyHidden } from '@mui/utils';
import GitHubIcon from '@mui/icons-material/GitHub';
import { GoogleIcon } from '../internals/components/CustomIcons';
import { SIGN_IN } from '../../../../../packages/db/src/sign-in-words';
import { joinFromInvite, prefilledEmail, submitCredentials } from '../internals/auth-forms';
import { forgetSignedOutNote, readSignedOutNote } from '../internals/auth';
import TurnstileBox from './TurnstileBox';
import {
  browserStorage,
  firstEmptyField,
  forgetPendingAddress,
  gateHeading,
  gateTitle,
  oauthReturnPath,
  oauthSignIn,
  placeRefusal,
  readLastDoor,
  readPendingAddress,
  rememberLastDoor,
  rememberPendingAddress,
  urlNotice,
} from '../internals/gate-copy';
import { SCAN_LANDING, doorQuery, pendingScan, readPendingScan, scanWaitingLine, useScanHost } from '../internals/pending-scan';
import { promoFromSearch, signupBannerLine } from '../internals/promo-logic';
import GateFrame, { CheckEmail, GateHeading, Notice, WithStrong, ctaSx, focusIfWide, useGateTitle } from './GateFrame';
import { EmailField, FIELD_MSG_ID, LockedEmailField, PasswordField } from './GateFields';

// The sign-in gate — shown INSTEAD of the dashboard when there is no valid
// session — and, at #/signup, the sign-up page. Redesigned with the app audit
// (2026-09-30, sign-in brief, critic r2): one heading, the notice slot for
// whatever arrived in the URL, the doors, then the form, whose own answers sit
// next to what was typed. The decisions are pure functions in
// internals/gate-copy.js; this file draws them.
//
// The provider buttons are plain top-level navigations to the same-origin
// OAuth start routes (GET answers a 302; the SPA holds no secrets); the
// callback sets the HttpOnly session cookie and brings the browser back — or
// lands a refusal in the hash (#/auth?error=not_allowed&seen=...). The email
// form posts to /api/auth/login (200 sets the cookie; we reload so the session
// check reads it) or /api/auth/signup (202: a link is mailed, nothing is
// signed in until it is opened).
//
// "SEND THE LINK AGAIN". login/route.ts answers 403 only to the right password
// for an address not confirmed yet, which since CVL-570 only an account made
// before it can reach (a new one holds a random password until its link is
// opened); signup/route.ts, posted the same address, sends that address's link
// again (a confirmed address gets nothing). For a new account the way back is
// the 401's "never opened your link" line, and /api/auth/reset sends the same
// link to an unconfirmed address.

const SWITCH = {
  signin: { lead: 'New to Convertlyft?', label: 'Create an account', href: '#/signup' },
  signup: { lead: 'Already have an account?', label: 'Sign in', href: '#/home' },
};

const searchOf = () => (typeof window === 'undefined' ? '' : window.location.search);

/** The consent path an OAuth connect parked before sending this browser to sign in. */
const readOauthNext = () => {
  if (typeof document === 'undefined') return null;
  const hit = document.cookie.split(';').map((c) => c.trim()).find((c) => c.startsWith('cvl_oauth_next='));
  return hit ? hit.slice('cvl_oauth_next='.length) : null;
};

export { oauthReturnPath };

/** "Last used" on the door this browser used last (sign-in only; gate-copy.js readLastDoor).
 *  A child after the label, not endIcon: endIcon sizes its child to 20px. On
 *  the filled button it takes a wash of the button's own white text. */
const LastUsed = ({ onFill = false }) => (
  <Chip
    component="span"
    data-last-used=""
    label="Last used"
    size="small"
    sx={{ ml: 1, height: 20, fontSize: 11, ...(onFill ? { color: 'inherit', bgcolor: 'rgba(255, 255, 255, 0.2)', borderColor: 'rgba(255, 255, 255, 0.5)', '& .MuiChip-label': { color: 'inherit' } } : {}) }}
  />
);

LastUsed.propTypes = { onFill: PropTypes.bool };

/**
 * @param {{
 *   mode?: 'signin' | 'signup',
 *   error?: string | null,
 *   seen?: string | null,
 *   verified?: string | null,
 *   invite?: { token: string, email?: string, hasAccount?: boolean, workspaceName?: string } | null,
 *   title?: string,
 *   lede?: string,
 *   forLine?: string,
 *   notice?: { text: string, strong: string | null } | null,
 *   initialEmail?: string,
 *   onCarry?: (email: string) => void,
 * }} props
 */
export default function SignInGate({
  mode: routeMode = 'signin',
  error,
  seen,
  verified,
  invite,
  title,
  lede,
  forLine,
  notice: inviteNotice,
  initialEmail,
  onCarry,
}) {
  // OPENED FROM AN INVITE LINK, the page has no mode to pick and no address to
  // type (Asana, Slack — Pageflows "Accepting an invite"). The invite names the
  // address, and whether that address already has an account decides the one
  // thing asked: set a password and join, or sign in and join. A 409 from the
  // join door (the account appeared since the card was read) flips to sign-in.
  const [accountExists, setAccountExists] = React.useState(Boolean(invite?.hasAccount));
  const joining = Boolean(invite) && !accountExists;
  const mode = invite ? (joining ? 'signup' : 'signin') : routeMode;
  // F1: opened by an AI app's connect, the heading says which app and what next.
  const oauth = invite ? null : oauthSignIn(searchOf(), readOauthNext());
  const heading = gateHeading({ mode, verified: invite ? null : verified, oauth });
  const joinWhat = invite?.workspaceName ?? 'the workspace';
  const submitLabel = invite
    ? joining
      ? `Join ${joinWhat}`
      : `Sign in and join ${joinWhat}`
    : mode === 'signup'
      ? 'Create account'
      : 'Sign in';
  // A free scan this sign-up carries (/start's ?scan=, or the copy /seo-audit
  // kept): kept under the key the SEO room claims from, carried on both
  // provider doors, and opened after an email sign-in (internals/pending-scan.js).
  const [scan] = React.useState(() => (invite ? null : pendingScan(searchOf(), browserStorage())));
  const scanSite = useScanHost(scan);
  const scanLine = scan ? scanWaitingLine(scanSite) : null;
  // Admin A3: a `?promo=` link's code rides both provider doors; the callback
  // redeems it once the account exists. Said here so the person knows it is kept.
  const [promo] = React.useState(() => (invite ? null : promoFromSearch(searchOf())));
  const doors = doorQuery({ inviteToken: invite?.token ?? null, scan, promo });
  // The address, in order: the invite's own; the one typed on the screen this
  // person came from; the one this browser kept at "Check your email" (only on
  // the confirmation landing); /start's ?email=.
  const [email, setEmail] = React.useState(
    () => invite?.email ?? (initialEmail || (verified === '1' ? readPendingAddress() : '') || prefilledEmail(searchOf())),
  );
  const [password, setPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  // The form's own answer, placed by internals/gate-copy.js placeRefusal.
  const [refusal, setRefusal] = React.useState(null);
  const [sentTo, setSentTo] = React.useState(null);

  // Slice 4: the door used last, marked on the sign-in screen only; and the
  // one-time note a sign-out leaves (internals/auth.js afterSignOut).
  const [lastDoor] = React.useState(() => readLastDoor());
  const lastUsed = invite || mode !== 'signin' ? null : lastDoor;
  const [signedOut] = React.useState(() => !invite && readSignedOutNote());
  // GRW-3: the provider page takes ~5–6 s to load. The pressed door says so (SIGN_IN), and every later press of
  // either door does nothing; back from the provider via the back/forward cache, the doors come back.
  const [opening, setOpening] = React.useState(null);
  React.useEffect(() => {
    const back = (e) => { if (e.persisted) setOpening(null); };
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);
  // CVL-494: still on this page 10 s after the press (the trip to the provider stalled), the doors come back.
  React.useEffect(() => {
    if (!opening) return undefined;
    const t = setTimeout(() => setOpening(null), 10_000);
    return () => clearTimeout(t);
  }, [opening]);
  const pressDoor = (door) => (e) => {
    if (opening) { e.preventDefault(); return; }
    rememberLastDoor(door);
    // A press that opens a new tab or window leaves this page where it is, so nothing locks.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    setOpening(door);
  };
  const doorState = (door) => ({
    'aria-disabled': opening ? true : undefined,
    'aria-busy': opening === door ? true : undefined,
    sx: { whiteSpace: 'nowrap', ...(opening ? { cursor: opening === door ? 'progress' : 'default' } : null) },
  });
  // A ring the size of the logo it replaces: the pressed button's own busy mark, not a loading placeholder.
  const spinner = (
    <Box
      component="span"
      aria-hidden
      data-spinner
      sx={{
        display: 'inline-block',
        width: 16,
        height: 16,
        border: '2px solid currentColor',
        borderRightColor: 'transparent',
        borderRadius: '50%',
        animation: 'cvlDoorSpin .8s linear infinite',
        '@keyframes cvlDoorSpin': { to: { transform: 'rotate(360deg)' } },
        '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
      }}
    />
  );
  React.useEffect(() => {
    if (signedOut) forgetSignedOutNote();
  }, [signedOut]);

  useGateTitle(gateTitle(sentTo ? 'checkEmail' : invite ? 'join' : mode, invite?.workspaceName));

  // Switching modes clears what the other mode said. The ROUTE's mode, not the
  // derived one: an invite flipping to sign-in on a 409 must keep the sentence
  // that says why.
  React.useEffect(() => {
    setRefusal(null);
    setSentTo(null);
  }, [routeMode]);

  // The confirmation address is in Email now (read above); this browser forgets it.
  React.useEffect(() => {
    if (verified === '1') forgetPendingAddress();
  }, [verified]);

  // On arrival, a wide screen puts the cursor in the first field still to type.
  const arrival = sentTo ? 'sent' : routeMode;
  React.useEffect(() => {
    if (arrival === 'sent') return;
    const fields = [
      { id: 'gate-email', value: document.getElementById('gate-email')?.value, locked: Boolean(invite) },
      { id: 'gate-password', value: document.getElementById('gate-password')?.value },
    ];
    focusIfWide(firstEmptyField(fields));
  }, [arrival, invite]);

  const showRefusal = (result) => {
    const place = placeRefusal(result, { lockedEmail: Boolean(invite), mode });
    setRefusal({ message: result.message, ...place });
    if (place.slot !== 'form') focusIfWide(`gate-${place.slot}`);
  };

  const checkEmail = (address) => {
    rememberPendingAddress(address);
    setSentTo(address);
  };

  // H10: the person check, once the server has asked for it ({ siteKey, token, round }).
  const [captcha, setCaptcha] = React.useState(null);
  const onCaptchaToken = React.useCallback((token) => setCaptcha((c) => (c ? { ...c, token } : c)), []);

  const onSubmit = async (event) => {
    event.preventDefault();
    if (busy) return;
    rememberLastDoor('email');
    setBusy(true);
    setRefusal(null);
    const result = joining
      ? await joinFromInvite(invite.token, password)
      : await submitCredentials(mode, { email: email.trim(), password, inviteToken: invite?.token, captchaToken: captcha?.token ?? null, promo });
    // A token works once: show a fresh check for the next try.
    if (result.captchaSiteKey || captcha) setCaptcha((c) => ({ siteKey: result.captchaSiteKey ?? c.siteKey, token: null, round: (c?.round ?? 0) + 1 }));
    if (!result.ok) {
      if (result.accountExists) setAccountExists(true);
      showRefusal(result);
      setBusy(false);
      return;
    }
    if (result.verificationSent) {
      // CVL-462 row 2: a copied invite link — the address is verified first; the seat comes with that link.
      checkEmail(result.email ?? invite?.email ?? '');
      setBusy(false);
      return;
    }
    if (invite) {
      // Into the workspace just joined. NOT a reload in place: this link has
      // now been used, and its own page would say it "doesn't work any more".
      window.location.hash = result.workspaceId ? `#/home?ws=${result.workspaceId}` : '#/home';
      window.location.reload();
      return;
    }
    if (mode === 'signup') {
      checkEmail(email.trim());
      setBusy(false);
      return;
    }
    // An app connecting over OAuth sent this browser here to sign in first; go
    // back to its consent screen (oauthReturnPath keeps it to that one path).
    const back = oauthReturnPath(readOauthNext());
    if (back) {
      document.cookie = 'cvl_oauth_next=; Path=/; Max-Age=0; SameSite=Lax; Secure';
      window.location.assign(back);
      return;
    }
    // A free scan waiting: open the crawl findings, whose claim takes it.
    if (readPendingScan(browserStorage())) window.location.hash = SCAN_LANDING;
    // The cookie is set; a reload lands the session check on it.
    window.location.reload();
  };

  // The 403's one press: the same address to sign-up, which sends the link again
  // for an address not confirmed yet (see the top of this file). CVL-570: sign-up
  // takes no password, so none is sent.
  const sendLinkAgain = async () => {
    if (busy) return;
    setBusy(true);
    const result = await submitCredentials('signup', { email: email.trim(), inviteToken: invite?.token, promo });
    setBusy(false);
    if (!result.ok) {
      showRefusal(result);
      return;
    }
    setRefusal(null);
    checkEmail(email.trim());
  };

  // "Change it": back to the sign-up form with the address kept.
  const changeAddress = (event) => {
    setSentTo(null);
    if (routeMode === 'signup') event.preventDefault();
  };

  const notice = inviteNotice ?? urlNotice({ error, seen, verified });
  const marked = (field) => Boolean(refusal?.invalid.includes(field));
  const under = (slot) => (refusal?.slot === slot ? refusal.message : null);
  const unconfirmed = Boolean(refusal?.unconfirmed);

  return (
    <GateFrame>
      {sentTo ? (
        <CheckEmail
          kind="signup"
          address={sentTo}
          onResend={() => submitCredentials('signup', { email: sentTo, inviteToken: invite?.token, promo })}
          onChange={invite ? undefined : changeAddress}
        />
      ) : (
        <>
          <GateHeading title={title ?? heading.title} lede={lede ?? heading.lede} />
          {signedOut && mode === 'signin' ? (
            <Typography id="signed-out" role="status" variant="body2" sx={{ mt: -1.5, color: 'text.secondary' }}>
              You’re signed out.
            </Typography>
          ) : null}
          {promo ? (
            <Typography id="promo-waiting" variant="body2" sx={{ mt: -1.5, color: 'text.secondary', overflowWrap: 'anywhere' }}>
              <WithStrong text={signupBannerLine(promo)} strong={promo} />
            </Typography>
          ) : null}
          {scanLine ? (
            <Typography id="scan-waiting" variant="body2" sx={{ mt: -1.5, color: 'text.secondary', overflowWrap: 'anywhere' }}>
              <WithStrong text={scanLine.text} strong={scanLine.strong} />
            </Typography>
          ) : null}
          {forLine && !inviteNotice ? (
            <Typography id="invite-for" variant="body2" sx={{ mt: -1.5, color: 'text.secondary', overflowWrap: 'anywhere' }}>
              This invite works only for{' '}
              <Box component="b" sx={{ color: 'text.primary' }}>
                {forLine}
              </Box>
              . Use that address with Google, GitHub or a password.
            </Typography>
          ) : null}
          {notice ? (
            <Notice id={invite ? 'invite-for' : undefined}>
              <WithStrong text={notice.text} strong={notice.strong} />
            </Notice>
          ) : null}

          {/* Owner Q30 (CVL-580, 2026-10-29): one order on every sign-up screen, as on the free scans' walls and /start:
              Google is the blue button, GitHub the white one, then email underneath. The 400px panel stacks the two
              doors (side by side, "Continue with GitHub" does not fit half of it). */}
          <Stack spacing={1.5}>
            <Button
              variant="contained"
              fullWidth
              href={`/api/auth/google/start${doors}`}
              onClick={pressDoor('google')}
              startIcon={opening === 'google' ? spinner : <GoogleIcon />}
              {...doorState('google')}
              sx={[doorState('google').sx, ctaSx]}
            >
              {opening === 'google' ? SIGN_IN.openingGoogle : 'Continue with Google'}
              {lastUsed === 'google' ? <LastUsed onFill /> : null}
            </Button>
            <Button
              variant="outlined"
              color="inherit"
              fullWidth
              href={`/api/auth/github/start${doors}`}
              onClick={pressDoor('github')}
              startIcon={opening === 'github' ? spinner : <GitHubIcon />}
              {...doorState('github')}
            >
              {opening === 'github' ? SIGN_IN.openingGithub : 'Continue with GitHub'}
              {lastUsed === 'github' ? <LastUsed /> : null}
            </Button>
            <Box component="span" role="status" sx={visuallyHidden}>
              {opening === 'google' ? SIGN_IN.openingGoogle : opening === 'github' ? SIGN_IN.openingGithub : ''}
            </Box>
          </Stack>

          <Divider>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              {mode === 'signup' ? 'Or start free with email' : 'Or sign in with email'}
            </Typography>
          </Divider>

          <Box component="form" onSubmit={onSubmit}>
            <Stack spacing={2}>
              {invite ? (
                <LockedEmailField value={invite.email ?? ''} describedBy="invite-for" />
              ) : (
                <EmailField
                  value={email}
                  onChange={setEmail}
                  invalid={marked('email')}
                  message={under('email')}
                  describedBy={marked('email') && refusal?.slot === 'password' ? FIELD_MSG_ID : undefined}
                />
              )}
              {mode === 'signup' && !joining ? (
                <Typography id="signup-no-password" variant="body2" sx={{ color: 'text.secondary' }}>{SIGN_IN.signupNoPassword}</Typography>
              ) : (
              <PasswordField
                label={joining ? 'Set a password' : 'Password'}
                value={password}
                onChange={setPassword}
                choosing={mode === 'signup'}
                forgot={mode === 'signin' ? { href: '#/forgot', onClick: () => onCarry?.(email.trim()) } : null}
                invalid={marked('password')}
                message={under('password')}
              />
              )}
              {mode === 'signin' && !invite && refusal?.slot === 'password' ? (
                // CVL-570: an account whose emailed link was never opened has no password yet; signing up again resends it.
                <Typography id="gate-never-opened" variant="body2" sx={{ color: 'text.secondary' }}>
                  <Link href="#/signup">{SIGN_IN.neverOpened}</Link>
                </Typography>
              ) : null}
              {under('form') ? <Notice id="gate-form-msg">{under('form')}</Notice> : null}
              {captcha ? <TurnstileBox key={captcha.round} siteKey={captcha.siteKey} onToken={onCaptchaToken} /> : null}
              {unconfirmed ? (
                <Button type="button" variant="contained" fullWidth disabled={busy} onClick={sendLinkAgain} sx={ctaSx}>
                  Send the link again
                </Button>
              ) : null}
              <Button type="submit" variant="outlined" fullWidth disabled={busy}>
                {busy ? 'One moment…' : submitLabel}
                {lastUsed === 'email' && !busy ? <LastUsed /> : null}
              </Button>
            </Stack>
          </Box>

          {invite ? null : (
            <Typography variant="body2" sx={{ color: 'text.secondary', textAlign: 'center' }}>
              {SWITCH[mode].lead}{' '}
              <Link href={SWITCH[mode].href} sx={{ fontWeight: 600 }}>
                {SWITCH[mode].label}
              </Link>
            </Typography>
          )}
        </>
      )}
    </GateFrame>
  );
}

SignInGate.propTypes = {
  mode: PropTypes.oneOf(['signin', 'signup']),
  error: PropTypes.string,
  seen: PropTypes.string,
  /** '1' or '0' off the emailed verification link's landing. */
  verified: PropTypes.string,
  /** Opened from an invite link (TEAM-INVITES S5): the token, and what the card said. */
  invite: PropTypes.shape({
    token: PropTypes.string.isRequired,
    email: PropTypes.string,
    hasAccount: PropTypes.bool,
    workspaceName: PropTypes.string,
  }),
  title: PropTypes.string,
  lede: PropTypes.string,
  /** The invited address, for the line above the doors ("This invite works only for …"). */
  forLine: PropTypes.string,
  /** A sentence for the notice slot above the doors, such as an invite's wrong-address refusal. */
  notice: PropTypes.shape({ text: PropTypes.string.isRequired, strong: PropTypes.string }),
  /** The address typed on the screen this person came from (kept in memory, never in the URL). */
  initialEmail: PropTypes.string,
  /** Hands the typed address up before "Forgot password?" leaves this screen. */
  onCarry: PropTypes.func,
};
