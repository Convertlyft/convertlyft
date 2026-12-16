import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { canChangeLine, groupApps } from '../../internals/connect-your-ai';
import { lastUsedText, shortDate, stamp } from '../../internals/developer-tokens';

// YOUR AI APPS (CVL-388 S29, owner 2026-10-18: "Group cards, no auto-revoke"). One card
// per app however many times it signed in, how many connections and when it was last
// used; one Disconnect, confirmed, removes every connection of that app. The single
// connections open under the card for anyone who wants to see them.

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const used = (iso, now) => (iso ? `last used ${lastUsedText(iso, now)}` : 'not used yet');

/** The list, pure props, so it renders without a fetch in a test. */
export function AiAppCards({ read, wsName, onDisconnect, onRetry, now = new Date() }) {
  if (!read) {
    return <Typography variant="body2" sx={{ color: 'text.secondary' }}>Reading the AI apps connected to {wsName}…</Typography>;
  }
  if (read.state !== 'ready') {
    return (
      <Alert severity="error" action={<Button color="inherit" size="small" onClick={onRetry}>Try again</Button>}>
        We could not read which AI apps are connected to {wsName}, so we cannot say.
      </Alert>
    );
  }
  const apps = groupApps(read.tokens);
  if (apps.length === 0) {
    return (
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        No AI app is connected to {wsName} yet. When you press Allow on the Convertlyft sign-in page, the app shows up here.
      </Typography>
    );
  }
  const byId = new Map((read.tokens ?? []).map((t) => [t.id, t]));
  return (
    <Stack spacing={1.5} component="ul" sx={{ listStyle: 'none', p: 0, m: 0 }} aria-label="Connected AI apps">
      {apps.map((a) => (
        <Card key={a.app} component="li" variant="outlined" sx={{ p: 2, display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <Box sx={{ flex: '1 1 16rem', minWidth: 0 }}>
            <Typography variant="subtitle1" component="h4" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{a.app}</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {plural(a.ids.length, 'connection', 'connections')} ·{' '}
              <span title={a.last_used_at ? stamp(a.last_used_at) : undefined}>{used(a.last_used_at, now)}</span>
            </Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              Can read: numbers, recordings, errors and SEO · {canChangeLine(a.scopes)}
            </Typography>
            {a.ids.length > 1 ? (
              <Box component="details" sx={{ mt: 0.5 }}>
                <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>Show each connection</Typography>
                <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                  {a.ids.map((id) => {
                    const t = byId.get(id);
                    return (
                      <Typography key={id} component="li" variant="body2" sx={{ color: 'text.secondary' }}>
                        Connected <span title={stamp(t.created_at)}>{shortDate(t.created_at)}</span> · {used(t.last_used_at ?? null, now)}
                      </Typography>
                    );
                  })}
                </Box>
              </Box>
            ) : null}
          </Box>
          <Button variant="outlined" color="error" size="small" onClick={() => onDisconnect(a)} sx={{ flex: 'none' }}>
            Disconnect
          </Button>
        </Card>
      ))}
    </Stack>
  );
}

AiAppCards.propTypes = {
  read: PropTypes.object,
  wsName: PropTypes.string,
  onDisconnect: PropTypes.func.isRequired,
  onRetry: PropTypes.func.isRequired,
  now: PropTypes.instanceOf(Date),
};

/** Confirm, then revoke every connection of one app. `onConfirm(app)` answers { ok, message }. */
export function DisconnectDialog({ app, wsName, onClose, onConfirm }) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(null);
  const last = React.useRef(app);
  if (app) last.current = app;
  const shown = app ?? last.current;
  React.useEffect(() => { setBusy(false); setError(null); }, [app?.app]);

  const confirm = async () => {
    setBusy(true);
    const outcome = await onConfirm(app);
    setBusy(false);
    if (!outcome.ok) setError(outcome.message);
  };

  return (
    <Dialog open={Boolean(app)} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby="disconnect-title">
      <DialogTitle id="disconnect-title" sx={{ overflowWrap: 'anywhere' }}>Disconnect {shown?.app}?</DialogTitle>
      <DialogContent>
        <DialogContentText variant="body2">
          {shown?.app} stops reading {wsName} from its next question
          {shown && shown.ids.length > 1 ? (shown.ids.length === 2 ? ', on both of its connections' : `, on all ${shown.ids.length} of its connections`) : ''}. To use it again, connect it again
          and press Allow.
        </DialogContentText>
        {error ? <Alert severity="error" role="alert" sx={{ mt: 2 }}>{error}</Alert> : null}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button variant="outlined" onClick={onClose} disabled={busy} sx={{ flex: { xs: 1, sm: 'none' } }}>Cancel</Button>
        <Button
          variant="contained"
          color="error"
          onClick={confirm}
          disabled={busy}
          sx={{ flex: { xs: 1, sm: 'none' } }}
        >
          {error ? 'Try again' : 'Disconnect'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

DisconnectDialog.propTypes = {
  app: PropTypes.object,
  wsName: PropTypes.string,
  onClose: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired,
};
