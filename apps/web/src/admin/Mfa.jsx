import * as React from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { adminFetch } from './lib/api';
import { totpErrorText } from './lib/copy';

// The second factor (decisions doc §2, R2): enrol an authenticator app on the
// first sign-in, then a 6-digit code every sign-in. Nothing in the console
// opens until the server has lifted this session to aal2.
export default function Mfa() {
  const [state, setState] = React.useState({ loading: true });
  const [code, setCode] = React.useState('');
  const [error, setError] = React.useState(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    adminFetch('/api/admin/auth/mfa')
      .then((s) => setState({ loading: false, enrolled: s.enrolled }))
      .catch((e) => {
        if (e.status === 401) window.location.hash = '#/login';
        else setState({ loading: false, failed: true });
      });
  }, []);

  const enrol = async () => {
    setBusy(true);
    setError(null);
    try {
      const factor = await adminFetch('/api/admin/auth/mfa', { method: 'POST', body: { step: 'enroll' } });
      setState((s) => ({ ...s, factor }));
    } catch (e) {
      setError(totpErrorText(e.code));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await adminFetch('/api/admin/auth/mfa', {
        method: 'POST',
        body: { step: 'verify', code, factorId: state.factor?.factorId },
      });
      // A full reload, not a hash change: react-admin decided "not signed in"
      // when this screen opened, and must ask again now the session is aal2.
      window.location.hash = '#/';
      window.location.reload();
    } catch (e) {
      setError(totpErrorText(e.code));
      if (e.status === 401) window.location.hash = '#/login';
    } finally {
      setBusy(false);
    }
  };

  const needsEnrolment = !state.loading && !state.failed && !state.enrolled && !state.factor;
  const canVerify = !state.loading && (state.enrolled || state.factor);
  return (
    <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center', p: 2 }}>
      <Card sx={{ width: '100%', maxWidth: 420 }}>
        <CardContent>
          <Typography variant="h5" component="h1" gutterBottom>
            Authenticator code
          </Typography>
          {state.failed ? <Alert severity="error">The sign-in service did not answer. Reload to try again.</Alert> : null}
          {needsEnrolment ? (
            <>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Admin needs an authenticator app. Set one up once; every sign-in and every money action then asks for its
                code.
              </Typography>
              <Button variant="contained" onClick={enrol} disabled={busy}>
                Set up an authenticator
              </Button>
            </>
          ) : null}
          {state.factor ? (
            <Box sx={{ mb: 2 }}>
              <Typography variant="body2" sx={{ mb: 1 }}>
                Scan this with your authenticator app, then enter the code it shows.
              </Typography>
              <Box
                component="img"
                src={state.factor.qrCode}
                alt="QR code for your authenticator app"
                sx={{ width: 200, height: 200, display: 'block', bgcolor: '#fff' }}
              />
              <Typography variant="caption" sx={{ display: 'block', mt: 1, wordBreak: 'break-all' }}>
                Cannot scan? Enter this key: <b>{state.factor.secret}</b>
              </Typography>
            </Box>
          ) : null}
          {canVerify ? (
            <Box component="form" onSubmit={verify} sx={{ display: 'grid', gap: 2 }}>
              <TextField
                label="6-digit code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                slotProps={{ htmlInput: { inputMode: 'numeric', autoComplete: 'one-time-code' } }}
                autoFocus
              />
              <Button type="submit" variant="contained" disabled={busy || code.length !== 6}>
                Verify
              </Button>
            </Box>
          ) : null}
          {error ? (
            <Alert severity="error" sx={{ mt: 2 }}>
              {error}
            </Alert>
          ) : null}
        </CardContent>
      </Card>
    </Box>
  );
}
