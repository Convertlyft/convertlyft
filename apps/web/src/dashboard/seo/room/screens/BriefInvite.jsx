import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../../internals/connect-call';
import { fmtDate } from '../format';

// CVL-388 S28-b — "Invite a writer": the Owner or an Admin gives one address sign-in access to THIS brief only
// (connect-server brief-access-routes.ts). The button exists only where the list read answers 200: switched off
// (CVL_WRITER_INVITES), or a Member's seat, answers 404/403 and nothing is drawn.

export function accessLine(a) {
  if (a.status === 'accepted') return `Has access${a.accepted_at ? ` since ${fmtDate(a.accepted_at)}` : ''}`;
  return a.expired ? 'Invite expired' : `Invited · link works until ${fmtDate(a.expires_at)}`;
}

// A refused or missing clipboard rejects (Safari refuses a write made after an await).
const copyText = (text) => Promise.resolve().then(() => navigator.clipboard.writeText(text));

export default function BriefInvite({ ws, briefId, keyword, toast, canInvite = true, initialOpen = false }) {
  const [list, setList] = React.useState(null);
  const [open, setOpen] = React.useState(initialOpen);
  const [email, setEmail] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState(null);
  const [tick, setTick] = React.useState(0);
  // #1839 review: the new invite's link stays on screen, named for its address (mail is off and the token is stored only
  // as a hash, so a refused copy must not lose it); Copy link copies it again inside its own press. A row's copy of the
  // brief's own link never replaces it: a refused one shows that link on its row.
  const [made, setMade] = React.useState(null);
  const [refused, setRefused] = React.useState(false);
  const [rowRefused, setRowRefused] = React.useState(null);
  React.useEffect(() => {
    let live = true;
    connectCall(`/connect/brief-access?ws=${encodeURIComponent(ws)}&brief_id=${encodeURIComponent(briefId)}`)
      .then((r) => { if (live) setList(r.status === 200 ? r.body.access ?? [] : null); });
    return () => { live = false; };
  }, [ws, briefId, tick]);
  // Not ready (thin, still writing, off target): no new invites, but whoever has access is still listed and can be removed.
  if (list === null || (!canInvite && list.length === 0)) return null;
  const copyMade = (m) => { setMade(m); copyText(m.link).then(() => { setRefused(false); toast?.(`Invite link copied: send it to ${m.email} yourself`); }, () => setRefused(true)); };
  const copyRow = (a) => copyText(briefLink).then(() => { setRowRefused(null); toast?.(`Link to the brief copied: send it to ${a.email}`); }, () => setRowRefused(a.id));
  // Someone who accepted opens the brief itself: its own address carries no token, access is checked by their account.
  const briefLink = `${window.location.origin}${window.location.pathname}#/writer-brief/${briefId}`;

  const invite = async () => {
    setBusy(true);
    setProblem(null);
    const r = await connectCall('/connect/brief-access', { method: 'POST', body: { ws, action: 'invite', brief_id: briefId, email } });
    setBusy(false);
    if (r.status !== 200) {
      setProblem(r.body?.error === 'bad_email' ? 'That is not an email address.' : r.body?.error === 'already_has_access' ? 'They already have access: Copy link on their row gives them the brief again.' : 'That did not work. Try again.');
      return;
    }
    setEmail('');
    setTick((t) => t + 1);
    if (r.body.emailed) toast?.(`Invite sent to ${r.body.access.email}`);
    else copyMade({ link: r.body.link, email: r.body.access.email });
  };
  const remove = async (a) => {
    const r = await connectCall('/connect/brief-access', { method: 'POST', body: { ws, action: 'revoke', id: a.id } });
    if (r.status === 200) { toast?.(`${a.email} can no longer open this brief`); setTick((t) => t + 1); if (made?.email === a.email) setMade(null); }
  };

  const label = canInvite ? 'Invite a writer' : 'Who can open this brief';
  return (
    <>
      <Button size="small" variant="outlined" onClick={() => setOpen(true)} sx={{ whiteSpace: 'nowrap', flex: 'none' }}>{label}</Button>
      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="xs" aria-labelledby="brief-invite-title">
        <DialogTitle id="brief-invite-title">{label}</DialogTitle>
        <DialogContent>
          {canInvite ? (
            <>
              <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
                They sign in with this address to read the brief for “{keyword}”. They see this brief only — not your numbers, not the rest of the site.
              </Typography>
              {/* A phone stacks the field over the button: side by side, the input and Send invite were too close to tap. */}
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { xs: 'stretch', sm: 'flex-start' } }}>
                <TextField size="small" fullWidth type="email" label="Their email" value={email} onChange={(e) => setEmail(e.target.value)}
                  error={Boolean(problem)} helperText={problem ?? ' '} slotProps={{ htmlInput: { 'aria-label': 'Writer email', style: { minHeight: 24 } } }} />
                <Button variant="contained" onClick={invite} disabled={busy || !email.trim()} sx={{ whiteSpace: 'nowrap', mt: { sm: '1px' } }}>{busy ? 'Sending…' : 'Send invite'}</Button>
              </Stack>
            </>
          ) : (
            <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
              New invites wait until this brief is ready to write from. Whoever already has access can still be removed.
            </Typography>
          )}
          {made && canInvite ? (
            <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', mb: 1 }}>
              <TextField size="small" fullWidth label={`Link to send to ${made.email}`} value={made.link} onFocus={(e) => e.target.select()}
                helperText={refused ? 'We couldn’t copy it: copy the link from the box.' : ' '} slotProps={{ htmlInput: { readOnly: true } }} />
              <Button variant="outlined" onClick={() => copyMade(made)} sx={{ whiteSpace: 'nowrap', mt: '1px' }}>Copy link</Button>
            </Stack>
          ) : null}
          {list.length ? (
            <Stack component="ul" spacing={1} sx={{ m: 0, mt: 1, p: 0, listStyle: 'none' }} aria-label="Who can open this brief">
              {list.map((a) => (
                <Stack component="li" key={a.id} spacing={0.5}>
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                    <Stack sx={{ flexGrow: 1, minWidth: 0 }}>
                      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{a.email}</Typography>
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>{accessLine(a)}</Typography>
                    </Stack>
                    {a.status === 'accepted' && canInvite ? (
                      <Button size="small" aria-label={`Copy link for ${a.email}`} onClick={() => copyRow(a)}>Copy link</Button>
                    ) : null}
                    <Button size="small" color="error" onClick={() => remove(a)}>Remove</Button>
                  </Stack>
                  {rowRefused === a.id ? (
                    <Typography variant="caption" sx={{ overflowWrap: 'anywhere' }}>We couldn’t copy it. Send {a.email} this link: {briefLink}</Typography>
                  ) : null}
                </Stack>
              ))}
            </Stack>
          ) : <Typography variant="caption" sx={{ color: 'text.secondary' }}>Nobody else can open this brief yet.</Typography>}
        </DialogContent>
        <DialogActions><Button onClick={() => setOpen(false)}>Done</Button></DialogActions>
      </Dialog>
    </>
  );
}
BriefInvite.propTypes = { ws: PropTypes.string.isRequired, briefId: PropTypes.string.isRequired, keyword: PropTypes.string.isRequired, toast: PropTypes.func, canInvite: PropTypes.bool, initialOpen: PropTypes.bool };
