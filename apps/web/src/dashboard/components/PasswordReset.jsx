import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import { confirmEmailWithPassword, confirmPasswordReset, requestPasswordReset, submitCredentials } from '../internals/auth-forms';
import TurnstileBox from './TurnstileBox';
import { browserStorage, firstEmptyField, forgetPendingAddress, gateTitle, placeRefusal } from '../internals/gate-copy';
import { SCAN_LANDING, readPendingScan } from '../internals/pending-scan';
import { sendAdsSignup, sendSignupCompleted } from '../internals/signup-event';
import GateFrame, { CheckEmail, GateHeading, GoToSignIn, Notice, ctaSx, focusIfWide, useGateTitle } from './GateFrame';
import { EmailField, PasswordField } from './GateFields';
import SignInGate from './SignInGate';

// CVL-612 P-01/P-02: what the link confirms, said before the press, from its own chunk (the gate's budgets). A chunk
// that cannot load reads as no answer: the page goes on, and seats nobody.
const LinkFacts = React.lazy(() => import('./LinkFacts').catch(() => ({ default: NoFacts })));
function NoFacts({ onRead }) {
  React.useEffect(() => onRead({ ok: false, deadLink: false }), [onRead]);
  return null;
}
NoFacts.propTypes = { onRead: PropTypes.func.isRequired };

// FORGOT PASSWORD, AND SETTING A NEW ONE (TEAM-INVITES S7, §5.5, Q16).
//
// There was a backend and no page: the reset email pointed at a /reset that
// answered 404 on production (measured 2026-09-15). The email now lands on the
// dashboard, whose gate screen opens SetNewPassword off the recovery fragment.
//
// THE SIGN-IN FRAME (app audit 2026-09-30, sign-in brief). Both pages moved
// into the gate's one frame, with labels above the fields, the eye inside the
// password field and the server's rule under it. "Check your email" is the
// same wording as sign-up's, with a resend on the spot. A dead link is said
// where it is found: a dead reset LINK (GoTrue's otp_expired fragment) opens
// Forgot password with the reason; a link that dies on SAVE (401) disables the
// field and turns the one button into "Send a new link". Never green: a sent
// email is not a win.
//
// THE SAME SENTENCE WHETHER OR NOT THE ACCOUNT EXISTS. The server answers 200
// for any well-formed address, and the page must not put the difference back.

/**
 * @param {{ sentTo?: string | null, initialEmail?: string, deadLink?: boolean }} props
 */
export function ForgotPassword({ sentTo: initialSentTo = null, initialEmail = '', deadLink = false }) {
  const [email, setEmail] = React.useState(initialEmail);
  const [sentTo, setSentTo] = React.useState(initialSentTo);
  const [busy, setBusy] = React.useState(false);
  const [refusal, setRefusal] = React.useState(null);

  useGateTitle(gateTitle(sentTo ? 'checkEmail' : 'forgot'));
  React.useEffect(() => {
    if (!sentTo) focusIfWide(firstEmptyField([{ id: 'gate-email', value: document.getElementById('gate-email')?.value }]));
  }, [sentTo]);

  // H10: the person check, once the server has asked for it.
  const [captcha, setCaptcha] = React.useState(null);
  const onCaptchaToken = React.useCallback((token) => setCaptcha((c) => (c ? { ...c, token } : c)), []);

  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    const result = await requestPasswordReset(email, fetch, captcha?.token ?? null);
    if (result.captchaSiteKey || captcha) setCaptcha((c) => ({ siteKey: result.captchaSiteKey ?? c.siteKey, token: null, round: (c?.round ?? 0) + 1 }));
    setBusy(false);
    if (result.ok) setSentTo(email.trim());
    else setRefusal({ message: result.message, ...placeRefusal(result, { mode: 'forgot' }) });
  };

  if (sentTo) {
    return (
      <GateFrame>
        <CheckEmail kind="reset" address={sentTo} onResend={() => requestPasswordReset(sentTo)} />
        <GoToSignIn />
      </GateFrame>
    );
  }
  return (
    <GateFrame>
      <GateHeading
        title="Forgot password"
        // The dead-link notice already says what to do; the lede would say it twice.
        lede={deadLink ? null : 'Enter your account’s email and we’ll send a link to reset your password.'}
      />
      {deadLink ? <Notice>That reset link has expired or was already used. Enter your email and we’ll send a new one.</Notice> : null}
      <Box component="form" onSubmit={submit}>
        <Stack spacing={2}>
          <EmailField
            value={email}
            onChange={setEmail}
            invalid={Boolean(refusal?.invalid.includes('email'))}
            message={refusal?.slot === 'email' ? refusal.message : null}
          />
          {refusal?.slot === 'form' ? <Notice>{refusal.message}</Notice> : null}
          {captcha ? <TurnstileBox key={captcha.round} siteKey={captcha.siteKey} onToken={onCaptchaToken} /> : null}
          <Button type="submit" variant="contained" fullWidth disabled={busy} sx={ctaSx}>
            {busy ? 'One moment…' : deadLink ? 'Send a new link' : 'Send reset link'}
          </Button>
        </Stack>
      </Box>
      <GoToSignIn centred />
    </GateFrame>
  );
}

ForgotPassword.propTypes = {
  /** Opened from a dead reset link (GoTrue's otp_expired fragment). */
  deadLink: PropTypes.bool,
  /** The address typed on sign-in, or the signed-in session's. Never from the URL. */
  initialEmail: PropTypes.string,
  sentTo: PropTypes.string,
};

export function SetNewPassword({ token }) {
  const [password, setPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  // The link died on save (401): the field is spent and the button says what is next.
  const [expired, setExpired] = React.useState(false);
  const [refusal, setRefusal] = React.useState(null);

  useGateTitle(gateTitle(done ? 'saved' : 'setPassword'));
  React.useEffect(() => {
    focusIfWide('gate-password');
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    if (expired) {
      window.location.hash = '#/forgot';
      return;
    }
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    const result = await confirmPasswordReset(token, password);
    setBusy(false);
    if (result.ok) {
      setDone(result.endedEverywhere ? 'ended' : 'notEnded');
      return;
    }
    if (result.status === 401) {
      setExpired(true);
      setRefusal({ message: result.message, slot: 'form', invalid: [] });
      return;
    }
    setRefusal({ message: result.message, ...placeRefusal(result, { mode: 'reset' }) });
  };

  if (done) {
    return (
      <GateFrame>
        <GateHeading title="Password saved" lede={DONE_LEDE[done]} />
        <Button href="#/home" variant="contained" fullWidth sx={ctaSx}>
          Go to sign in
        </Button>
      </GateFrame>
    );
  }
  return (
    <GateFrame>
      <GateHeading title="Set a new password" />
      <Box component="form" onSubmit={submit}>
        <Stack spacing={2}>
          <PasswordField
            label="New password"
            value={password}
            onChange={setPassword}
            choosing
            disabled={expired}
            invalid={Boolean(refusal?.invalid.includes('password'))}
            message={refusal?.slot === 'password' ? refusal.message : null}
          />
          {refusal?.slot === 'form' ? <Notice>{refusal.message}</Notice> : null}
          <Button type="submit" variant="contained" fullWidth disabled={busy} sx={ctaSx}>
            {busy ? 'One moment…' : expired ? 'Send a new link' : 'Save new password'}
          </Button>
        </Stack>
      </Box>
    </GateFrame>
  );
}

SetNewPassword.propTypes = { token: PropTypes.string.isRequired };

// CVL-1074: a reset signs out every other browser and stops every AI app connection and token. The page says which
// happened; the second line is shown only when the server could not confirm it all ended.
const DONE_LEDE = {
  ended:
    'Your new password is saved. Every other browser, AI app and token is now signed out. After you sign in, connect your AI apps again and make new tokens on the Developer page.',
  notEnded:
    'Your new password is saved, but signing out your other browsers, AI apps and tokens did not finish. Write to support@convertlyft.example and we will finish it.',
};

// CHOOSE YOUR PASSWORD — where the emailed confirmation link lands. Sign-up
// takes no password (CVL-570), so the person holding the link sets it here, the
// only place it is chosen, and that press is what confirms the email. Then they are signed in with it. A dead
// link shows the sign-in page's own dead-link notice; if the sign-in after a
// good press fails, the sign-in page says the email is confirmed.
export function ChoosePassword({ token }) {
  const [password, setPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [landing, setLanding] = React.useState(null); // '0' dead link, '1' confirmed but not signed in
  const [refusal, setRefusal] = React.useState(null);
  const [ownWorkspace, setOwnWorkspace] = React.useState(false);
  // The link as read (LinkFacts), null until then: the press waits for it (review of #1881), a dead link opens the
  // sign-in page's notice, and the invite's seat is asked for only when the page showed where and the box is off.
  const [read, setRead] = React.useState(null);
  const onRead = React.useCallback((r) => (!r.ok && r.deadLink ? setLanding('0') : setRead(r)), []);
  const join = Boolean(read?.ok && read.joining && !ownWorkspace);

  useGateTitle(gateTitle('choosePassword'));
  React.useEffect(() => {
    focusIfWide('gate-password');
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    const result = await confirmEmailWithPassword(token, password, fetch, { join });
    if (!result.ok) {
      setBusy(false);
      if (result.deadLink) setLanding('0');
      else setRefusal({ message: result.message, ...placeRefusal(result, { mode: 'reset' }) });
      return;
    }
    forgetPendingAddress();
    sendSignupCompleted(); // [removed when published: a note that named a real site or a private business detail]
    const adsSent = sendAdsSignup(); // and the Google Ads Sign-up conversion
    const signedIn = await submitCredentials('signin', { email: result.email, password });
    if (!signedIn.ok) {
      setBusy(false);
      setLanding('1');
      return;
    }
    // The cookie is set; a reload lands the session check on it — on the crawl
    // findings when a free scan is waiting, whose claim takes it (pending-scan.js).
    await adsSent;
    const hash = readPendingScan(browserStorage()) ? SCAN_LANDING : '#/home';
    // CVL-587: a ?promo= sign-up lands with its outcome, as the provider doors' callback lands (PromoNotice reads it).
    if (result.promoStatus) {
      window.location.assign(`/app/?promo_status=${encodeURIComponent(result.promoStatus)}${hash}`);
      return;
    }
    window.location.hash = hash;
    window.location.reload();
  };

  if (landing) return <SignInGate mode="signin" verified={landing} />;
  return (
    <GateFrame>
      <GateHeading title="Choose your password" lede="This confirms your email and sets the password you will sign in with.">
        <React.Suspense fallback={null}>
          <LinkFacts token={token} ownWorkspace={ownWorkspace} onOwnWorkspace={setOwnWorkspace} onRead={onRead} />
        </React.Suspense>
      </GateHeading>
      <Box component="form" onSubmit={submit}>
        <Stack spacing={2}>
          <PasswordField
            label="Password"
            value={password}
            onChange={setPassword}
            choosing
            invalid={Boolean(refusal?.invalid.includes('password'))}
            message={refusal?.slot === 'password' ? refusal.message : null}
          />
          {refusal?.slot === 'form' ? <Notice>{refusal.message}</Notice> : null}
          <Button type="submit" variant="contained" fullWidth disabled={busy || !read} sx={ctaSx}>
            {busy ? 'One moment…' : 'Confirm and sign in'}
          </Button>
        </Stack>
      </Box>
    </GateFrame>
  );
}

ChoosePassword.propTypes = { token: PropTypes.string.isRequired };
