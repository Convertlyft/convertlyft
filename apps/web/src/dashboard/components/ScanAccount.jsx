import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SCAN_ACCOUNT_PENDING as W } from '../../../../../packages/db/src/owner-words';
import { browserStorage } from '../internals/gate-copy';
import { SCAN_KEY, SCAN_LANDING } from '../internals/pending-scan';
import { sendAdsSignup, sendSignupCompleted } from '../internals/signup-event';
import GateFrame, { GateHeading, Notice, ctaSx, useGateTitle } from './GateFrame';
import SignInGate from './SignInGate';

// CVL-567 (owner, 2026-10-29) — THE FREE SCAN EMAIL'S LINK OPENS A FREE ACCOUNT.
//
// The email's link lands here (#/auth?scan_account=<token>, read once by internals/auth.js). Nothing is made on
// arrival: a mail scanner can open a link, so the account is made on the person's PRESS (POST /api/auth/scan-account).
// Before the press the screen names the address the link is for, masked, so a link someone forwarded is never a
// silent sign-in to their account. After it: signed in, with the scan kept for the crawl findings' claim
// (pending-scan.js); an address that already has an account signs in as usual, with the scan waiting.
// The owner's words (Q4, 2026-11-01: owner-words.ts SCAN_ACCOUNT_PENDING); the flag stays off until the owner switches it on.

async function post(body) {
  try {
    const res = await fetch('/api/auth/scan-account', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

const keepScan = (scanId) => {
  try { if (typeof scanId === 'string') browserStorage()?.setItem(SCAN_KEY, scanId); } catch { /* the room asks again */ }
};

export function ScanAccount({ token }) {
  const [address, setAddress] = React.useState(null); // the masked address, once the link answers
  const [dead, setDead] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(null);
  const [signIn, setSignIn] = React.useState(false);
  useGateTitle(W.screenHeading);

  React.useEffect(() => {
    let live = true;
    post({ token, peek: true }).then((r) => {
      if (!live) return;
      if (r.status === 200 && typeof r.body?.email === 'string') setAddress(r.body.email);
      else setDead(true);
    });
    return () => { live = false; };
  }, [token]);

  const open = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    const r = await post({ token, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    if (r.status === 200 && r.body?.status === 'signed_in') {
      keepScan(r.body.scan_id);
      if (r.body.created) {
        sendSignupCompleted();
        await sendAdsSignup();
      }
      window.location.hash = SCAN_LANDING;
      window.location.reload();
      return;
    }
    if (r.status === 200 && r.body?.status === 'sign_in') {
      keepScan(r.body.scan_id);
      setSignIn(true);
      return;
    }
    setBusy(false);
    if (r.status === 400) setDead(true);
    // The door's own sentence (a 503's, or the 429's); a dropped connection is the dead-link line's retry.
    else setFailed(typeof r.body?.error === 'string' ? r.body.error : W.dead);
  };

  // An address with an account already: the sign-in screen, the scan waiting for it.
  if (signIn) return <SignInGate mode="signin" title={W.haveAccount} />;
  return (
    <GateFrame>
      <GateHeading title={W.screenHeading}>
        {address ? (
          <Typography variant="body1" sx={{ color: 'text.secondary' }}><b>{address}</b></Typography>
        ) : null}
      </GateHeading>
      <Stack spacing={2}>
        {dead ? <Notice>{W.dead}</Notice> : null}
        {failed ? <Notice>{failed}</Notice> : null}
        {dead ? null : (
          <Button type="button" variant="contained" fullWidth disabled={busy || !address} onClick={open} sx={ctaSx}>
            {busy ? 'One moment…' : W.screenButton}
          </Button>
        )}
      </Stack>
    </GateFrame>
  );
}

ScanAccount.propTypes = { token: PropTypes.string.isRequired };
