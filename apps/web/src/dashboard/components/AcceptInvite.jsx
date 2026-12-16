import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { connectCall } from '../internals/connect-call';
import { gateTitle, inviteCardOutcome, inviteCopy, invitedAddress } from '../internals/gate-copy';
import GateFrame, { GateHeading, GoToSignIn, Notice, WithStrong, ctaSx, useGateTitle } from './GateFrame';
import SignInGate from './SignInGate';

// THE PAGE AN INVITE LINK OPENS — #/invite/<token> (TEAM-INVITES §5.3, Q32).
//
// One frame, one sentence saying who invited whom to what, one button
// (Smartsheet's accept screen, docs/design/revamp/refs/team/smartsheet-accept/).
// Redesigned with the app audit (2026-09-30, sign-in brief): the heading and
// lede are the invite EMAIL's own, so the click from the email reads as one
// step; every state sits in the sign-in frame; and only a real 404 says the
// link is dead — no answer, a 5xx or a 429 is our service, and says so.
//
// SIGNED OUT, the sign-in page itself carries the invite: Google and GitHub
// start with `?invite=`, and the invited address is a locked field, not typed.
// An address with no account yet sets a password and is in (POST
// /api/auth/join — the link is the proof of the mailbox, so no second email);
// one that has an account signs in. Every door claims the seat before the gate
// lets anyone in. Asana's and Slack's accept screens, Pageflows 2026-09-20.
//
// THE ADDRESS IS THE WHOLE RULE (Q13). A person signed in as someone else is
// told which address the invite is for, and the one button says where it
// leads ("Sign out and continue as …") — never a button the server would refuse.

/** While the card is read: the frame and a skeleton of what is coming, never a blank page. */
export function InviteLoading() {
  useGateTitle(gateTitle('invite'));
  return (
    <GateFrame>
      <Stack spacing={1.25} aria-hidden>
        <Skeleton variant="rounded" width="60%" height={29} />
        <Skeleton variant="rounded" height={14} sx={{ mt: 0.75 }} />
        <Skeleton variant="rounded" width="78%" height={14} />
        <Skeleton variant="rounded" height={44} sx={{ mt: 1.75, borderRadius: 1 }} />
      </Stack>
      <Typography variant="caption" role="status" sx={{ color: 'text.secondary' }}>
        Checking this invite…
      </Typography>
    </GateFrame>
  );
}

/** A link that opens nothing, or a read that failed: a heading, a sentence, the way out. */
function InviteEnd({ heading, body, onRetry }) {
  useGateTitle(gateTitle('invite'));
  return (
    <GateFrame>
      <GateHeading title={heading} lede={body} />
      {onRetry ? (
        <Button variant="contained" fullWidth onClick={onRetry} sx={ctaSx}>
          Try again
        </Button>
      ) : null}
      <GoToSignIn centred={Boolean(onRetry)} />
    </GateFrame>
  );
}

InviteEnd.propTypes = { body: PropTypes.string.isRequired, heading: PropTypes.string.isRequired, onRetry: PropTypes.func };

/** Signed in: who, the invite, and one button that says where it leads. */
function InviteSignedIn({ card, signedInAs, mismatch, busy, problem, onAccept, onSwitchAccount }) {
  const copy = inviteCopy(card);
  useGateTitle(gateTitle('join', card.workspaceName));
  return (
    <GateFrame signedInAs={signedInAs} onSignOut={onSwitchAccount}>
      <GateHeading title={copy.heading} lede={copy.lede} />
      {mismatch ? (
        <>
          <Notice id="invite-for">
            <WithStrong text={mismatch.text} strong={mismatch.strong} />
          </Notice>
          <Button variant="contained" fullWidth onClick={onSwitchAccount} sx={ctaSx}>
            {`Sign out and continue as ${mismatch.strong}`}
          </Button>
        </>
      ) : (
        <>
          {problem ? <Notice>{problem}</Notice> : null}
          <Button variant="contained" fullWidth disabled={busy} onClick={onAccept} sx={ctaSx}>
            {busy ? 'One moment…' : `Join ${card.workspaceName}`}
          </Button>
        </>
      )}
    </GateFrame>
  );
}

InviteSignedIn.propTypes = {
  busy: PropTypes.bool,
  card: PropTypes.object.isRequired,
  mismatch: PropTypes.shape({ strong: PropTypes.string, text: PropTypes.string }),
  onAccept: PropTypes.func,
  onSwitchAccount: PropTypes.func,
  problem: PropTypes.string,
  signedInAs: PropTypes.string.isRequired,
};

/**
 * @param {{
 *   token: string,
 *   card?: { workspaceName: string, invitedByEmail: string | null, email: string, role: string, status: string, hasAccount?: boolean } | null,
 *   unreachable?: boolean,
 *   onRetry?: () => void,
 *   session?: { email?: string | null } | null,
 *   error?: string,
 *   forEmail?: string,
 *   busy?: boolean,
 *   problem?: string | null,
 *   onAccept?: () => void,
 *   onSwitchAccount?: () => void,
 * }} props
 */
export default function AcceptInvite({ token, card, unreachable, onRetry, session, error, forEmail, busy, problem, onAccept, onSwitchAccount }) {
  if (!card && unreachable) {
    return (
      <InviteEnd
        heading="We couldn’t check this invite right now."
        body="The link itself may be fine. We couldn’t reach our service, or it was busy, so try again in a moment."
        onRetry={onRetry ?? (() => window.location.reload())}
      />
    );
  }
  if (!card) {
    return (
      <InviteEnd
        heading="This invite link doesn’t work any more."
        body="It may have been cancelled, or already used. Ask the person who invited you to send a new one."
      />
    );
  }
  if (card.status === 'expired') return <InviteEnd heading="This invite has expired." body={inviteCopy(card).expired} />;

  const copy = inviteCopy(card);
  const invited = invitedAddress(card, forEmail);
  const signedInAs = session?.email ?? null;
  const wrongAddress =
    error === 'wrong_email' || (signedInAs !== null && signedInAs.trim().toLowerCase() !== card.email.trim().toLowerCase());
  const mismatch = wrongAddress
    ? { text: `This invite is for ${invited}. Sign in with that address to accept it.`, strong: invited }
    : null;

  if (signedInAs !== null) {
    return (
      <InviteSignedIn
        card={card}
        signedInAs={signedInAs}
        mismatch={mismatch}
        busy={busy}
        problem={problem}
        onAccept={onAccept}
        onSwitchAccount={onSwitchAccount}
      />
    );
  }

  // Signed out: the sign-in page, carrying the invite. A refusal from a
  // sign-in with the wrong address rides in the notice slot, in place of the line.
  return (
    <SignInGate
      invite={{ token, email: card.email, hasAccount: card.hasAccount, workspaceName: card.workspaceName }}
      title={copy.heading}
      lede={copy.lede}
      forLine={card.email}
      notice={mismatch}
    />
  );
}

AcceptInvite.propTypes = {
  busy: PropTypes.bool,
  card: PropTypes.shape({
    email: PropTypes.string,
    hasAccount: PropTypes.bool,
    invitedByEmail: PropTypes.string,
    role: PropTypes.string,
    status: PropTypes.string,
    workspaceName: PropTypes.string,
  }),
  error: PropTypes.string,
  forEmail: PropTypes.string,
  onAccept: PropTypes.func,
  onRetry: PropTypes.func,
  onSwitchAccount: PropTypes.func,
  problem: PropTypes.string,
  session: PropTypes.shape({ email: PropTypes.string }),
  token: PropTypes.string.isRequired,
  /** The card could not be read (no answer, 5xx, 429) — not the same as a dead link. */
  unreachable: PropTypes.bool,
};

/**
 * The route: reads the card with no account, and for a signed-in account posts
 * accept and lands in the workspace it joined.
 * @param {{ token: string, session?: { email?: string | null } | null, params?: { error?: string, for?: string }, onSignOut?: () => void }} props
 */
export function InvitePage({ token, session, params, onSignOut }) {
  // undefined while the card is read; then the card, or null (dead / unreachable).
  const [card, setCard] = React.useState(undefined);
  const [unreachable, setUnreachable] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState(null);

  React.useEffect(() => {
    let cancelled = false;
    setCard(undefined);
    connectCall(`/connect/team/invite?token=${encodeURIComponent(token)}`).then(({ status, body }) => {
      if (cancelled) return;
      const outcome = inviteCardOutcome(status, body);
      setUnreachable(outcome === 'unreachable');
      setCard(outcome === 'card' ? body : null);
    });
    return () => {
      cancelled = true;
    };
  }, [token, attempt]);

  const accept = async () => {
    setBusy(true);
    setProblem(null);
    const { status, body } = await connectCall('/connect/team/accept', { method: 'POST', body: { token } });
    setBusy(false);
    if (status === 200 && body?.workspace_id) {
      // A full load, so the workspace list is read again and includes this one.
      window.location.hash = `#/home?ws=${body.workspace_id}`;
      window.location.reload();
      return;
    }
    if (status === 403 && body?.invited_email) {
      setProblem(`This invite is for ${body.invited_email}. Sign in with that address to accept it.`);
    } else if (status === 410) {
      setCard((c) => (c ? { ...c, status: 'expired' } : c));
    } else {
      setProblem("That didn't go through. Try again.");
    }
  };

  if (card === undefined) return <InviteLoading />;
  return (
    <AcceptInvite
      token={token}
      card={card}
      unreachable={unreachable}
      onRetry={() => setAttempt((n) => n + 1)}
      session={session}
      error={params?.error}
      forEmail={params?.for}
      busy={busy}
      problem={problem}
      onAccept={accept}
      onSwitchAccount={onSignOut}
    />
  );
}

InvitePage.propTypes = {
  onSignOut: PropTypes.func,
  params: PropTypes.object,
  session: PropTypes.shape({ email: PropTypes.string }),
  token: PropTypes.string.isRequired,
};
