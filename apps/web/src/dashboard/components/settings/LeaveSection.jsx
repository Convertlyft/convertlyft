import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { connectCall } from '../../internals/connect-call';
import { useLiveJson } from '../../internals/useLiveJson';
import { CONFIRM_WORD, LEAVE_CAPTION, LEAVE_TITLE, closeHelp, deleteConfirm, deleteHelp, leaveProblem } from '../../internals/leave-logic';
import { withStepUp } from '../../internals/two-step';
import { SettingsRow, SettingsSection } from './SettingsRow';
import { useStepUp } from './StepUpDialog';

// SETTINGS → LEAVE ANY TIME (pricing v2 V8; owner decisions 2026-10-16, Q14). The billing account's
// owner closes the account (its data kept 12 months, then deleted; reopen any time before then) or
// deletes everything (sites stop recording at once, an email goes out, deleted after 72 hours unless
// cancelled here). Both presses need a recent sign-in and a typed word, and the two-step code when
// the owner has an authenticator (asked in place, useStepUp); the server records the request and the
// account-retention job erases through the one eraser. Every sentence is
// leave-logic.js's. With the pricing v2 switch off GET /connect/account is 404: nothing renders.

function ConfirmDialog({ open, title, body, word, button, busy, problem, onCancel, onConfirm }) {
  const [typed, setTyped] = React.useState('');
  React.useEffect(() => {
    if (!open) setTyped('');
  }, [open]);
  return (
    <Dialog open={open} onClose={onCancel} fullWidth maxWidth="sm">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ mb: 2 }}>
          {body}
        </Typography>
        <TextField
          size="small"
          fullWidth
          autoFocus
          label={`Type ${word} to confirm`}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          slotProps={{ htmlInput: { autoComplete: 'off', spellCheck: false } }}
        />
        {problem ? (
          <Alert severity="error" variant="outlined" sx={{ mt: 2 }}>
            {problem}
          </Alert>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onCancel}>Keep my account</Button>
        <Button color="error" variant="contained" disabled={busy || typed.trim().toLowerCase() !== word} onClick={onConfirm}>
          {busy ? 'One moment…' : button}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

ConfirmDialog.propTypes = {
  body: PropTypes.string.isRequired,
  busy: PropTypes.bool,
  button: PropTypes.string.isRequired,
  onCancel: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired,
  open: PropTypes.bool,
  problem: PropTypes.string,
  title: PropTypes.string.isRequired,
  word: PropTypes.string.isRequired,
};

export default function LeaveSection({ ws, you }) {
  const [version, setVersion] = React.useState(0);
  const isOwner = you?.role === 'owner';
  const live = useLiveJson(isOwner ? `${CONNECT_BASE}/connect/account?ws=${ws}` : null, { reread: String(version) });
  const [asking, setAsking] = React.useState(null); // 'close' | 'delete' | null
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState(null);
  const [note, setNote] = React.useState(null);
  const stepUp = useStepUp();

  const account = live.data?.account;
  // Not the account's owner, switch off (404), or not loaded: the section is not shown.
  if (!isOwner || !account) return null;

  const press = async (path, body) => {
    setBusy(true);
    setProblem(null);
    const res = await withStepUp(() => connectCall(path, { method: 'POST', body: { ws, ...body } }), stepUp.ask);
    setBusy(false);
    if (res.status !== 200) {
      setProblem(leaveProblem(res.status, res.body));
      return false;
    }
    setVersion((v) => v + 1);
    return true;
  };

  const closed = Boolean(account.closed_at) && !account.deleting;
  return (
    <SettingsSection id="leave" title={LEAVE_TITLE} caption={LEAVE_CAPTION}>
      {note ? (
        <Alert severity="success" variant="outlined" sx={{ mx: 2, mb: 1 }} onClose={() => setNote(null)}>
          {note}
        </Alert>
      ) : null}
      {problem && !asking ? (
        <Alert severity="error" variant="outlined" sx={{ mx: 2, mb: 1 }} onClose={() => setProblem(null)}>
          {problem}
        </Alert>
      ) : null}
      {account.deleting ? null : (
        <SettingsRow id="leave-close" label={closed ? 'Account closed' : 'Close the account'} help={closeHelp(account)}>
          {closed ? (
            <Button
              variant="outlined"
              size="small"
              disabled={busy}
              onClick={async () => {
                if (await press('/connect/account/reopen', {})) setNote('Reopened. Your sites take visits again, and nothing will be deleted.');
              }}
            >
              Reopen the account
            </Button>
          ) : (
            <Button variant="outlined" size="small" color="error" disabled={busy || account.close_refused === 'billed_by_shopify'} onClick={() => setAsking('close')}>
              Close the account
            </Button>
          )}
        </SettingsRow>
      )}
      <SettingsRow id="leave-delete" label={account.deleting ? 'Deletion scheduled' : 'Delete everything'} help={deleteHelp(account)}>
        {account.deleting ? (
          account.can_cancel ? (
            <Button
              variant="contained"
              size="small"
              disabled={busy}
              onClick={async () => {
                if (await press('/connect/account/reopen', {})) setNote('Deletion cancelled. Everything stays, and your sites record again.');
              }}
            >
              Cancel the deletion
            </Button>
          ) : null
        ) : (
          <Button variant="contained" size="small" color="error" disabled={busy || account.delete_refused === 'billed_by_shopify'} onClick={() => setAsking('delete')}>
            Delete everything
          </Button>
        )}
      </SettingsRow>
      {account.delete_refused === 'billed_by_shopify' ? (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', px: 2, pb: 2 }}>
          {leaveProblem(409, { error: 'billed_by_shopify' })}
        </Typography>
      ) : null}
      <ConfirmDialog
        open={asking === 'close'}
        title="Close this account?"
        body={closeHelp({ ...account, closed_at: null })}
        word={CONFIRM_WORD.close}
        button="Close the account"
        busy={busy}
        problem={problem}
        onCancel={() => {
          setAsking(null);
          setProblem(null);
        }}
        onConfirm={async () => {
          if (await press('/connect/account/close', { confirm: CONFIRM_WORD.close })) {
            setAsking(null);
            setNote('Closed. You can reopen it here any time before its data is deleted.');
          }
        }}
      />
      <ConfirmDialog
        open={asking === 'delete'}
        title="Delete everything?"
        body={deleteConfirm(account)}
        word={CONFIRM_WORD.delete}
        button="Delete everything"
        busy={busy}
        problem={problem}
        onCancel={() => {
          setAsking(null);
          setProblem(null);
        }}
        onConfirm={async () => {
          if (await press('/connect/account/delete', { confirm: CONFIRM_WORD.delete })) {
            setAsking(null);
            setNote('Deletion scheduled. We have emailed you a link to cancel it.');
          }
        }}
      />
      {stepUp.dialog}
    </SettingsSection>
  );
}

LeaveSection.propTypes = { you: PropTypes.object, ws: PropTypes.string.isRequired };
