import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { codeProblem, confirmTwoStep, twoStepStatus } from '../../internals/two-step';

// STEP-UP (H7, docs/design/CUSTOMER-2FA-AUDIT-2026-10-14.md slice 2). An owner's
// team change on a sign-in that has not passed the second factor is refused with
// `mfa_required`. Instead of a line pointing somewhere else on the page, this
// asks for the code in place — Stripe's "Verification required" on a team change
// — and the caller runs the same change again once it passes (`withStepUp`).
//
// Someone with no authenticator yet cannot type a code, so the prompt says so and
// takes them to Settings → Two-step sign-in, on this same page.

function StepUpDialog({ open, onDone }) {
  const [status, setStatus] = React.useState(null); // GET /api/auth/mfa body, or { failed: true }
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState(null);

  React.useEffect(() => {
    if (!open) return;
    setStatus(null);
    setCode('');
    setProblem(null);
    let live = true;
    twoStepStatus().then((res) => {
      if (live) setStatus(res.status === 200 ? res.body : { failed: true });
    });
    return () => {
      live = false;
    };
  }, [open]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    const res = await confirmTwoStep(code.trim());
    setBusy(false);
    if (res.status === 200) onDone(true);
    else setProblem(codeProblem(res.status, res.body));
  };

  // QA-131: going to Two-step sign-in waits until the dialog has closed. Closing returns focus to the button that
  // opened it (and scrolls back there), so the jump is made once the dialog is gone, and focus is not restored.
  const [goingToSetUp, setGoingToSetUp] = React.useState(false);
  const setUp = () => {
    setGoingToSetUp(true);
    onDone(false);
  };
  const arrive = () => {
    if (!goingToSetUp) return;
    setGoingToSetUp(false);
    const section = document.getElementById('two-step');
    if (!section) return;
    section.scrollIntoView({ block: 'start' });
    if (!section.hasAttribute('tabindex')) section.setAttribute('tabindex', '-1');
    section.focus({ preventScroll: true });
  };

  let content;
  let actions;
  if (!status) {
    content = <Typography variant="body2">One moment…</Typography>;
    actions = <Button color="inherit" onClick={() => onDone(false)}>Cancel</Button>;
  } else if (status.failed) {
    content = <Typography variant="body2">{codeProblem(0, null)}</Typography>;
    actions = <Button color="inherit" onClick={() => onDone(false)}>Close</Button>;
  } else if (!status.enrolled) {
    content = (
      <Typography variant="body2">
        Changing the team needs two-step sign-in, and this account has no authenticator yet. Set it up once — it takes a
        minute — then make the change again.
      </Typography>
    );
    actions = (
      <>
        <Button color="inherit" onClick={() => onDone(false)}>Cancel</Button>
        <Button variant="contained" onClick={setUp}>
          Set up two-step sign-in
        </Button>
      </>
    );
  } else {
    content = (
      <>
        <Typography variant="body2" sx={{ mb: 2 }}>
          To continue, enter the 6-digit code from your authenticator app. You won’t be asked again during this sign-in.
        </Typography>
        <TextField
          autoFocus
          fullWidth
          size="small"
          label="6-digit code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          slotProps={{ htmlInput: { inputMode: 'numeric', autoComplete: 'one-time-code', maxLength: 8 } }}
          error={Boolean(problem)}
          helperText={problem ?? ' '}
        />
        {status.recovery_codes_left > 0 ? (
          <Button size="small" onClick={setUp} sx={{ px: 0 }}>
            Lost your phone? Use a recovery code
          </Button>
        ) : null}
      </>
    );
    actions = (
      <>
        <Button color="inherit" onClick={() => onDone(false)}>Cancel</Button>
        <Button type="submit" variant="contained" disabled={busy || code.trim() === ''}>
          {busy ? 'Checking…' : 'Continue'}
        </Button>
      </>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={() => onDone(false)}
      fullWidth
      maxWidth="xs"
      disableRestoreFocus={goingToSetUp}
      slotProps={{ paper: { component: 'form', onSubmit: submit }, transition: { onExited: arrive } }}
    >
      <DialogTitle>Verification required</DialogTitle>
      <DialogContent>{content}</DialogContent>
      <DialogActions>{actions}</DialogActions>
    </Dialog>
  );
}

StepUpDialog.propTypes = {
  onDone: PropTypes.func.isRequired,
  open: PropTypes.bool.isRequired,
};

/**
 * `ask()` opens the prompt and resolves true once a code passed, false if it was
 * closed. Render `dialog` once; hand `ask` to `withStepUp`.
 */
export function useStepUp() {
  const [open, setOpen] = React.useState(false);
  const pending = React.useRef(null);
  const ask = React.useCallback(
    () =>
      new Promise((resolve) => {
        pending.current = resolve;
        setOpen(true);
      }),
    [],
  );
  const onDone = React.useCallback((passed) => {
    setOpen(false);
    pending.current?.(passed);
    pending.current = null;
  }, []);
  return { ask, dialog: <StepUpDialog open={open} onDone={onDone} /> };
}
