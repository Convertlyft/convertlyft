import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../dashboard/internals/severity';
import { bannerLines } from './account-banner-logic';
import { visibleInterval } from '../dashboard/internals/visible-interval';

// THE ONE APP-SHELL BANNER (admin module A7; decisions §4, §6.3, §9): view-as,
// suspended, paused, trial, promo and amend notices, from GET
// /api/account-status — the read that still answers when an account is locked.
// Exported for every slice that needs to tell the customer something about
// the account (A3's trial and promo lines are rows in account_notices).
// Words and colours: ./account-banner-logic.js (tested there).

const POLL_MS = 60_000;
export const ADMIN_HOME = 'https://admin.convertlyft.example/';

function useAccountStatus(ws) {
  const [status, setStatus] = React.useState(null);
  const load = React.useCallback(async () => {
    if (!ws) return;
    try {
      const res = await fetch(`/api/account-status?ws=${encodeURIComponent(ws)}`, { credentials: 'include' });
      setStatus(res.ok ? await res.json() : null);
    } catch {
      setStatus(null); // the banner is a notice, never a reason for the page to fail
    }
  }, [ws]);
  React.useEffect(() => {
    load();
    // C2: no polls from a hidden tab; one read when it is shown again.
    return visibleInterval(load, POLL_MS);
  }, [load]);
  return [status, load];
}

export default function AccountBanner({ ws }) {
  const [status, reload] = useAccountStatus(ws);
  const [now, setNow] = React.useState(() => Date.now());
  const viewing = Boolean(status?.view_as);
  React.useEffect(() => {
    if (!viewing) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [viewing]);

  const exit = async () => {
    await fetch('/api/view-as/exit', { method: 'POST', credentials: 'include' }).catch(() => {});
    window.location.assign(ADMIN_HOME);
  };
  const dismiss = async (id) => {
    await fetch('/api/account-status', {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'dismiss', id, ws }),
    }).catch(() => {});
    reload();
  };

  const lines = bannerLines(status, now);
  if (lines.length === 0) return null;
  return (
    <Stack spacing={1} sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }} role="status">
      {lines.map((line) => {
        const s = SEVERITIES[line.tone];
        return (
          <Box
            key={`${line.kind}-${line.id ?? ''}`}
            sx={{ border: '1px solid', borderColor: s.ink, bgcolor: s.wash, borderRadius: 1, px: 2, py: 1, display: 'flex', gap: 2, alignItems: 'center' }}
          >
            <Typography variant="body2" sx={{ color: s.ink, flexGrow: 1 }}>
              <strong>{line.label}: </strong>
              {line.text}
            </Typography>
            {line.exit ? <Button size="small" variant="outlined" color="error" onClick={exit}>Exit</Button> : null}
            {line.dismiss && !viewing ? <Button color="inherit" size="small" onClick={() => dismiss(line.id)}>Dismiss</Button> : null}
          </Box>
        );
      })}
    </Stack>
  );
}
