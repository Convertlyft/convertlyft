import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import { connectCall } from '../internals/connect-call';
import GateFrame, { GateHeading, GoToSignIn, Notice, WithStrong, ctaSx, useGateTitle } from './GateFrame';
import { InviteLoading } from './AcceptInvite';
import SignInGate from './SignInGate';
import { PENDING_BRIEF_INVITE } from '../internals/brief-invite-park';

// CVL-388 S28-b — THE PAGE A WRITER'S INVITE LINK OPENS: #/brief-invite/<token> (connect-server
// brief-access-routes.ts; owner-approved stills 2026-10-21). The team accept page's frame and rules (AcceptInvite.jsx):
// the heading is the email's own, one button says where it leads, only a real 404 says the link is dead, and the
// address is the whole rule — the account's own, confirmed address must be the invited one. Accepting opens that one
// brief (#/writer-brief/<id>) and nothing else of the site.

/** Session storage key: the invite a signed-out writer left to sign in (Google and GitHub come back to /app/). */
export { PENDING_BRIEF_INVITE };

/** Words for one card: the email's heading and a lede that says what the writer will and will not see. */
export function briefInviteCopy(card) {
  return {
    heading: `A content brief to write: “${card.keyword}”`,
    lede: `${card.invitedByEmail ?? 'Someone'} invited you to read one SEO content brief for ${card.workspaceName}. You see this brief only, nothing else of the site.`,
  };
}

function End({ heading, body, onRetry }) {
  useGateTitle('Content brief invite');
  return (
    <GateFrame>
      <GateHeading title={heading} lede={body} />
      {onRetry ? <Button variant="contained" fullWidth onClick={onRetry} sx={ctaSx}>Try again</Button> : null}
      <GoToSignIn centred={Boolean(onRetry)} />
    </GateFrame>
  );
}
End.propTypes = { body: PropTypes.string.isRequired, heading: PropTypes.string.isRequired, onRetry: PropTypes.func };

/** One card, every state, drawn from what the server said (`card`, or null for a dead link) and who is signed in. */
export function BriefInviteCard({ card, failed = false, session = null, busy = false, refusal = null, onAccept, onSignOut, onRetry }) {
  useGateTitle('Content brief invite');
  const signedInAs = session?.email ?? null;
  if (failed) return <End heading="We couldn't check this invite." body="Our service did not answer. Nothing is wrong with your link." onRetry={onRetry} />;
  if (!card) return <End heading="This link no longer works." body="It may have been withdrawn, replaced by a newer invite, or already used. If you accepted it before, ask the person who invited you for the brief's own link." />;
  if (card.status === 'expired') return <End heading="This invite has expired." body={`Invites last 7 days. Ask ${card.invitedByEmail ?? 'the person who invited you'} for a new one.`} />;
  const copy = briefInviteCopy(card);
  // Signed out: the sign-in page itself, carrying the invite's words and its address.
  if (signedInAs === null) return <SignInGate title={copy.heading} lede={copy.lede} forLine={card.email} />;
  const wrong = refusal === 'wrong_email' || signedInAs.trim().toLowerCase() !== card.email;
  return (
    <GateFrame signedInAs={signedInAs} onSignOut={onSignOut}>
      <GateHeading title={copy.heading} lede={copy.lede} />
      {wrong ? (
        <Notice id="brief-invite-for"><WithStrong text={`This invite is for ${card.email}. Sign in with that address to open the brief.`} strong={card.email} /></Notice>
      ) : refusal === 'email_unconfirmed' ? (
        <Notice id="brief-invite-confirm">Confirm your email first: open the link we sent to {card.email}, then come back here.</Notice>
      ) : refusal ? (
        <Notice id="brief-invite-failed">That didn&apos;t work. Try again in a moment.</Notice>
      ) : null}
      {wrong ? (
        <Button variant="contained" fullWidth onClick={onSignOut} sx={ctaSx}>Sign out and continue as {card.email}</Button>
      ) : (
        <Button variant="contained" fullWidth onClick={onAccept} disabled={busy} sx={ctaSx}>{busy ? 'Opening…' : 'Open the brief'}</Button>
      )}
    </GateFrame>
  );
}
BriefInviteCard.propTypes = {
  card: PropTypes.shape({ keyword: PropTypes.string, workspaceName: PropTypes.string, invitedByEmail: PropTypes.string, email: PropTypes.string, status: PropTypes.string }),
  failed: PropTypes.bool,
  session: PropTypes.shape({ email: PropTypes.string }),
  busy: PropTypes.bool,
  refusal: PropTypes.string,
  onAccept: PropTypes.func,
  onSignOut: PropTypes.func,
  onRetry: PropTypes.func,
};

const park = (token) => { try { sessionStorage.setItem(PENDING_BRIEF_INVITE, token); } catch { /* private mode: the link still works when opened again */ } };
const unpark = () => { try { sessionStorage.removeItem(PENDING_BRIEF_INVITE); } catch { /* nothing parked */ } };

export default function BriefInvitePage({ token, session, onSignOut, onOpen = (id) => { window.location.hash = `#/writer-brief/${id}`; } }) {
  const [state, setState] = React.useState({ loading: true, card: null, failed: false });
  const [busy, setBusy] = React.useState(false);
  const [refusal, setRefusal] = React.useState(null);
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    let live = true;
    setState({ loading: true, card: null, failed: false });
    connectCall(`/connect/brief-access/invite?token=${encodeURIComponent(token)}`).then((r) => {
      if (!live) return;
      setState({ loading: false, card: r.status === 200 ? r.body : null, failed: r.status !== 200 && r.status !== 404 });
    });
    return () => { live = false; };
  }, [token, tick]);
  const signedIn = Boolean(session?.email);
  React.useEffect(() => { if (!signedIn && state.card) park(token); }, [signedIn, state.card, token]);
  if (state.loading) return <InviteLoading />;
  const accept = async () => {
    setBusy(true);
    const r = await connectCall('/connect/brief-access/accept', { method: 'POST', body: { token } });
    setBusy(false);
    // #1839 review: used (another tab), removed or sent again (a new token) is the dead-link card; run out while open, expired.
    if (r.status === 200) { unpark(); onOpen(r.body.brief_id); }
    else if (r.status === 404) setState({ loading: false, card: null, failed: false });
    else if (r.status === 410) setState((s) => ({ ...s, card: { ...s.card, status: 'expired' } }));
    else setRefusal(r.body?.error ?? 'failed');
  };
  return (
    <BriefInviteCard card={state.card} failed={state.failed} session={session} busy={busy} refusal={refusal}
      onAccept={accept} onSignOut={onSignOut} onRetry={() => setTick((t) => t + 1)} />
  );
}
BriefInvitePage.propTypes = {
  token: PropTypes.string.isRequired,
  session: PropTypes.shape({ email: PropTypes.string }),
  onSignOut: PropTypes.func,
  onOpen: PropTypes.func,
};
