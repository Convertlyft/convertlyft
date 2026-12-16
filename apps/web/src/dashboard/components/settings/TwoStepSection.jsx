import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import {
  codeProblem,
  codesFile,
  confirmTwoStep,
  regenerateCodes,
  spendRecoveryCode,
  startTwoStep,
  turnOffTwoStep,
  twoStepLine,
  twoStepStatus,
} from '../../internals/two-step';
import { CantLoad, SettingsRow, SettingsSection } from './SettingsRow';

// SETTINGS → TWO-STEP SIGN-IN (H7, docs/design/SPEED-SCALE-BUILD.md). Account-wide,
// not per site: it is the person's own sign-in. Set up with an authenticator app
// (Supabase TOTP), confirm a code to unlock team and token changes for
// this sign-in, and a recovery code for a lost phone. The ten recovery codes are
// shown once, right after set-up; the server keeps only their fingerprints.

function CodeForm({ label, button, onSubmit, busy, problem, numeric = true }) {
  const [code, setCode] = React.useState('');
  return (
    <Box
      component="form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(code.trim());
      }}
      sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'flex-start' }}
    >
      <TextField
        size="small"
        label={label}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        slotProps={{ htmlInput: numeric ? { inputMode: 'numeric', autoComplete: 'one-time-code', maxLength: 8 } : { maxLength: 16 } }}
        error={Boolean(problem)}
        helperText={problem ?? ' '}
        sx={{ width: 220 }}
      />
      <Button type="submit" variant="contained" size="small" disabled={busy || code.trim() === ''} sx={{ mt: 0.25 }}>
        {busy ? 'One moment…' : button}
      </Button>
    </Box>
  );
}

CodeForm.propTypes = {
  busy: PropTypes.bool,
  button: PropTypes.string.isRequired,
  label: PropTypes.string.isRequired,
  numeric: PropTypes.bool,
  onSubmit: PropTypes.func.isRequired,
  problem: PropTypes.string,
};

export default function TwoStepSection() {
  const [status, setStatus] = React.useState(null); // GET body, or { failed: true }
  const [setup, setSetup] = React.useState(null); // { factor_id, qr_code, secret }
  const [codes, setCodes] = React.useState(null); // recovery codes, shown once
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState(null);
  const [recovering, setRecovering] = React.useState(false);
  const [note, setNote] = React.useState(null);
  const [turningOff, setTurningOff] = React.useState(false);

  const load = React.useCallback(async () => {
    const res = await twoStepStatus();
    setStatus(res.status === 200 ? res.body : { failed: true });
  }, []);
  React.useEffect(() => {
    load();
  }, [load]);

  const begin = async () => {
    setBusy(true);
    setProblem(null);
    const res = await startTwoStep();
    setBusy(false);
    if (res.status === 200) setSetup(res.body);
    else setProblem(codeProblem(res.status, res.body));
  };

  const confirm = async (code) => {
    setBusy(true);
    setProblem(null);
    const res = await confirmTwoStep(code, setup?.factor_id);
    setBusy(false);
    if (res.status !== 200) {
      setProblem(codeProblem(res.status, res.body));
      return;
    }
    setSetup(null);
    if (Array.isArray(res.body?.recovery_codes)) setCodes(res.body.recovery_codes);
    else setNote('Confirmed for this sign-in. You can change the team and API tokens now.');
    await load();
  };

  const recover = async (code) => {
    setBusy(true);
    setProblem(null);
    const res = await spendRecoveryCode(code);
    setBusy(false);
    if (res.status !== 200) {
      setProblem(res.body?.error === 'bad_code' ? 'That recovery code didn’t match, or it was already used.' : codeProblem(res.status, res.body));
      return;
    }
    setRecovering(false);
    setNote('Your authenticator is removed. Set two-step sign-in up again with your new phone.');
    await load();
  };

  // Both need this sign-in confirmed (aal2); the buttons only show then.
  const makeCodes = async () => {
    setBusy(true);
    setProblem(null);
    const res = await regenerateCodes();
    setBusy(false);
    if (res.status === 200 && Array.isArray(res.body?.recovery_codes)) setCodes(res.body.recovery_codes);
    else setProblem(codeProblem(res.status, res.body));
  };

  const turnOff = async () => {
    setBusy(true);
    setProblem(null);
    const res = await turnOffTwoStep();
    setBusy(false);
    setTurningOff(false);
    if (res.status !== 200) {
      setProblem(codeProblem(res.status, res.body));
      return;
    }
    setNote('Two-step sign-in is off, and its recovery codes no longer work.');
    await load();
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([codesFile(codes)], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'convertlyft-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  let body;
  // C27: /api/auth/mfa is never cached (sign-in state), so every visit checks again. A line that says so,
  // not a skeleton: the rest of the page is already drawn and this is the one thing still being asked.
  if (!status) {
    body = (
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        Checking whether two-step sign-in is on…
      </Typography>
    );
  } else if (status.failed) body = <CantLoad />;
  else if (codes) {
    body = (
      <Stack spacing={1}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          Two-step sign-in is on. Save these recovery codes now — this is the only time they are shown.
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Each one works once, if you lose your phone. Keep them somewhere other than your phone.
        </Typography>
        <Box component="ul" sx={{ m: 0, pl: 2.5, fontFamily: 'monospace', columns: { xs: 1, sm: 2 } }}>
          {codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </Box>
        <Box>
          <Button size="small" variant="outlined" onClick={() => navigator.clipboard?.writeText(codes.join('\n'))}>
            Copy the codes
          </Button>{' '}
          <Button size="small" variant="outlined" onClick={download}>
            Download
          </Button>{' '}
          <Button size="small" onClick={() => setCodes(null)}>
            I’ve saved them
          </Button>
        </Box>
      </Stack>
    );
  } else if (setup) {
    body = (
      <Stack spacing={1.5}>
        <Typography variant="body2">
          Scan this with an authenticator app (Google Authenticator, 1Password, Authy or similar), then enter the
          6-digit code it shows.
        </Typography>
        <Box component="img" src={setup.qr_code} alt="QR code for your authenticator app" sx={{ width: 180, height: 180, bgcolor: '#fff', p: 1, borderRadius: 1 }} />
        <Typography variant="caption" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
          Can’t scan it? Type this key instead: <Box component="span" sx={{ fontFamily: 'monospace' }}>{setup.secret}</Box>
        </Typography>
        <CodeForm label="6-digit code" button="Turn on" onSubmit={confirm} busy={busy} problem={problem} />
      </Stack>
    );
  } else {
    body = (
      <Stack spacing={1}>
        <Typography variant="body2">{twoStepLine(status)}</Typography>
        {note ? (
          <Typography variant="body2" role="status" sx={{ color: 'text.secondary' }}>
            {note}
          </Typography>
        ) : null}
        {!status.enrolled ? (
          <Box>
            <Button size="small" variant="contained" onClick={begin} disabled={busy}>
              Set up two-step sign-in
            </Button>
            {problem ? (
              <Typography variant="body2" sx={{ color: 'error.main', mt: 1 }}>
                {problem}
              </Typography>
            ) : null}
          </Box>
        ) : recovering ? (
          <CodeForm label="Recovery code" button="Use code" onSubmit={recover} busy={busy} problem={problem} numeric={false} />
        ) : turningOff ? (
          <Box>
            <Typography variant="body2" sx={{ mb: 1 }}>
              Turn off two-step sign-in? Your authenticator and recovery codes stop working, and changing the team or
              API tokens on a site you own will ask you to set it up again.
            </Typography>
            <Button color="inherit" size="small" onClick={() => setTurningOff(false)}>
              Keep it on
            </Button>{' '}
            <Button size="small" variant="contained" color="error" onClick={turnOff} disabled={busy}>
              Turn off two-step sign-in
            </Button>
          </Box>
        ) : (
          <>
            {status.aal !== 'aal2' ? (
              <CodeForm label="6-digit code" button="Confirm" onSubmit={confirm} busy={busy} problem={problem} />
            ) : (
              <Box>
                <Button size="small" variant="outlined" onClick={makeCodes} disabled={busy}>
                  Make new recovery codes
                </Button>{' '}
                <Button size="small" color="error" onClick={() => setTurningOff(true)} disabled={busy}>
                  Turn off two-step sign-in
                </Button>
                {problem ? (
                  <Typography variant="body2" role="alert" sx={{ color: 'error.main', mt: 1 }}>
                    {problem}
                  </Typography>
                ) : null}
              </Box>
            )}
            {status.recovery_codes_left > 0 ? (
              <Link component="button" type="button" variant="caption" onClick={() => setRecovering(true)} sx={{ alignSelf: 'flex-start' }}>
                Lost your phone? Use a recovery code
              </Link>
            ) : null}
          </>
        )}
      </Stack>
    );
  }

  return (
    <SettingsSection id="two-step" title="Two-step sign-in" caption="Your own sign-in, on every site you can open.">
      <SettingsRow
        id="settings-two-step"
        label="Authenticator code"
        help="Site owners need it to change the team or API tokens. Everyone else can turn it on too."
      >
        {body}
      </SettingsRow>
    </SettingsSection>
  );
}
