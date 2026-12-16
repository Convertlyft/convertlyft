import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { connectCall } from '../../internals/connect-call';
import { PRESETS, RIGHT_KEYS, RIGHT_LABELS } from '../../internals/team-logic';
import { ROLE_LABEL, removeSentence } from '../../internals/settingsPage';
import { refusalReason, withStepUp } from '../../internals/two-step';

// The Team section's dialogs (TEAM-INVITES S5, docs/design/TEAM-INVITES-2026-09-15.md
// §5.1–5.2), moved here unchanged from TeamCard.jsx when Settings was redesigned
// (app audit 2026-09-30). The invite form is PostHog's modal — a plain header
// saying the invite is bound to the address and when it lapses, "+ Add another" —
// with Harvest's rights nested under the role. Left out on purpose: PostHog's
// free-text message box (it puts the inviter's own words into mail from our
// domain). A seat that is not the Owner cannot give a right it lacks.

const ROLE_SENTENCE = {
  admin: 'Runs the workspace day to day. Can invite people.',
  member: 'Sees everything. Does only what you tick below.',
};

export function copy(text) {
  try {
    navigator.clipboard?.writeText(text);
  } catch {
    // Nothing to do: the link is on screen to select by hand.
  }
}

/** The rights checkboxes. A seat that is not the Owner cannot give a right it lacks. */
function RightsPicker({ value, onChange, you }) {
  return (
    <Stack>
      {RIGHT_KEYS.map((right) => {
        const grantable = you?.role === 'owner' || (you?.rights ?? []).includes(right);
        return (
          <FormControlLabel
            key={right}
            control={
              <Checkbox
                size="small"
                checked={value.includes(right)}
                disabled={!grantable}
                onChange={(e) =>
                  onChange(e.target.checked ? [...value, right] : value.filter((r) => r !== right))
                }
              />
            }
            label={RIGHT_LABELS[right]}
          />
        );
      })}
    </Stack>
  );
}

RightsPicker.propTypes = {
  onChange: PropTypes.func.isRequired,
  value: PropTypes.arrayOf(PropTypes.string).isRequired,
  you: PropTypes.object,
};

export function InviteDialog({ open, onClose, ws, you, wsName, onDone, askCode }) {
  const [emails, setEmails] = React.useState(['']);
  const [role, setRole] = React.useState('member');
  const [rights, setRights] = React.useState(PRESETS.member);
  const [busy, setBusy] = React.useState(false);
  const [results, setResults] = React.useState(null);
  const [problem, setProblem] = React.useState(null);

  const reset = () => {
    setEmails(['']);
    setRole('member');
    setRights(PRESETS.member);
    setResults(null);
    setProblem(null);
  };
  const close = () => {
    reset();
    onClose();
  };

  const pickRole = (next) => {
    setRole(next);
    // The preset is a starting point; a non-Owner's preset is capped at what they hold.
    setRights(PRESETS[next].filter((r) => you?.role === 'owner' || (you?.rights ?? []).includes(r)));
  };

  const addresses = emails.map((e) => e.trim()).filter(Boolean);

  const send = async () => {
    setBusy(true);
    setProblem(null);
    const { status, body } = await withStepUp(
      () => connectCall('/connect/team', { method: 'POST', body: { ws, action: 'invite', emails: addresses, role, rights } }),
      askCode,
    );
    setBusy(false);
    if (status !== 200) {
      setProblem(
        body?.error === 'bad_emails'
          ? `Check the address${addresses.length === 1 ? '' : 'es'}: ${(body.invalid ?? []).join(', ') || 'one is not a valid email'}.`
          : typeof body?.error === 'string'
            ? `That didn't go through: ${refusalReason(body.error)}.`
            : "That didn't go through. Try again.",
      );
      return;
    }
    setResults(body.invites ?? []);
    onDone();
  };

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
      <DialogTitle>Invite people to {wsName}</DialogTitle>
      <DialogContent>
        {results ? (
          <Stack spacing={1.5} sx={{ mt: 0.5 }}>
            {results.map((r) =>
              r.skipped ? (
                <Typography key={r.email} variant="body2">
                  {r.email} is already on this team.
                </Typography>
              ) : (
                <Stack key={r.email} direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  <Typography variant="body2" sx={{ flex: 1, minWidth: 200 }}>
                    {r.emailed
                      ? `Invite emailed to ${r.email}.`
                      : `We couldn't send the email to ${r.email}. Copy the link and send it yourself.`}
                  </Typography>
                  <Button size="small" onClick={() => copy(r.link)}>
                    Copy link
                  </Button>
                </Stack>
              ),
            )}
          </Stack>
        ) : (
          <Stack spacing={2} sx={{ mt: 0.5 }}>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              Each invite works only for that email address, for 7 days.
            </Typography>
            <Stack spacing={1}>
              {emails.map((value, i) => (
                <TextField
                  key={i}
                  label={i === 0 ? 'Email address' : undefined}
                  type="email"
                  value={value}
                  autoFocus={i === 0}
                  onChange={(e) => setEmails(emails.map((v, j) => (j === i ? e.target.value : v)))}
                  fullWidth
                  size="small"
                />
              ))}
              <Box>
                <Button size="small" onClick={() => setEmails([...emails, ''])}>
                  + Add another
                </Button>
              </Box>
            </Stack>
            <RadioGroup value={role} onChange={(e) => pickRole(e.target.value)}>
              {(you?.role === 'owner' ? ['admin', 'member'] : ['member']).map((r) => (
                <FormControlLabel
                  key={r}
                  value={r}
                  control={<Radio size="small" />}
                  label={
                    <Box>
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>
                        {ROLE_LABEL[r]}
                      </Typography>
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                        {ROLE_SENTENCE[r]}
                      </Typography>
                    </Box>
                  }
                  sx={{ alignItems: 'flex-start', mb: 0.5 }}
                />
              ))}
            </RadioGroup>
            <RightsPicker value={rights} onChange={setRights} you={you} />
            {problem ? (
              <Typography variant="body2" role="alert" sx={{ color: SEVERITIES.warn.ink }}>
                {problem}
              </Typography>
            ) : null}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={close}>{results ? 'Done' : 'Cancel'}</Button>
        {results ? null : (
          <Button variant="contained" disabled={busy || addresses.length === 0} onClick={send}>
            {busy ? 'Sending…' : addresses.length > 1 ? `Send ${addresses.length} invites` : 'Send invite'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

InviteDialog.propTypes = {
  askCode: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
  onDone: PropTypes.func.isRequired,
  open: PropTypes.bool.isRequired,
  ws: PropTypes.string,
  wsName: PropTypes.string,
  you: PropTypes.object,
};

/** Change a seat's or an invite's rights. `target` is { kind: 'seat'|'invite', ... }. */
export function EditRightsDialog({ target, onClose, ws, you, onDone, askCode }) {
  const [rights, setRights] = React.useState(target?.rights ?? []);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState(null);
  React.useEffect(() => setRights(target?.rights ?? []), [target]);

  const save = async () => {
    setBusy(true);
    setProblem(null);
    const body =
      target.kind === 'seat'
        ? { ws, action: 'set_rights', user_id: target.user_id, rights }
        : { ws, action: 'edit_invite', invite_id: target.id, role: target.role, rights };
    const res = await withStepUp(() => connectCall('/connect/team', { method: 'POST', body }), askCode);
    setBusy(false);
    if (res.status !== 200) {
      setProblem(typeof res.body?.error === 'string' ? `That didn't save: ${refusalReason(res.body.error)}.` : "That didn't save.");
      return;
    }
    onDone();
    onClose();
  };

  return (
    <Dialog open={Boolean(target)} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>Rights for {target?.email}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
          Everyone on the team can see every page of this dashboard. These are what {target?.email} can change.
        </Typography>
        <RightsPicker value={rights} onChange={setRights} you={you} />
        {problem ? (
          <Typography variant="body2" role="alert" sx={{ color: SEVERITIES.warn.ink }}>
            {problem}
          </Typography>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

EditRightsDialog.propTypes = {
  askCode: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
  onDone: PropTypes.func.isRequired,
  target: PropTypes.object,
  ws: PropTypes.string,
  you: PropTypes.object,
};

/** The remove confirm names the person in its title and repeats the verb on its button (Hotjar). */
export function RemoveDialog({ seat, wsName, onKeep, onRemove }) {
  return (
    <Dialog open={Boolean(seat)} onClose={onKeep} maxWidth="xs">
      <DialogTitle>Remove {seat?.email}?</DialogTitle>
      <DialogContent>
        <Typography variant="body2">{seat ? removeSentence(seat.email, wsName) : null}</Typography>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onKeep}>Keep</Button>
        <Button variant="contained" color="error" onClick={onRemove}>
          Remove
        </Button>
      </DialogActions>
    </Dialog>
  );
}

RemoveDialog.propTypes = {
  onKeep: PropTypes.func.isRequired,
  onRemove: PropTypes.func.isRequired,
  seat: PropTypes.object,
  wsName: PropTypes.string,
};
