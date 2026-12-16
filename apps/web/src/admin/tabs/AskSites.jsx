import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { adminFetch } from '../lib/api.js';
import { askSiteLine, flipAskSite } from '../lib/ask-sites.js';
import { Section, SimpleTable, ToneChip } from '../ops-parts';

// Owner decision 1 (2026-11-01): the sites Ask is switched on for. The pane shows, and a turn may start, only on a
// site switched on here (or while the switch for everyone, CVL_ASK_ENABLED, is on). Every flip asks why.
export default function AskSites({ sites }) {
  const [rows, setRows] = React.useState(sites ?? null);
  const [ws, setWs] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [error, setError] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setRows(sites ?? null); }, [sites]);

  const flip = async (id, enabled) => {
    setBusy(true);
    setError(null);
    try {
      await flipAskSite(id, enabled, reason);
      setReason('');
      if (enabled) setWs('');
      setRows((await adminFetch('/api/admin/ask?days=1')).askSites ?? []);
    } catch (e) {
      setError(e?.code === 'unchanged' ? 'It is already like that.' : (e?.message ?? 'The switch did not change.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Ask on these sites">
      <Typography variant="caption" color="text.secondary" component="p">
        Runtime flag ask_ws_ plus the site id, read by the start route and the pane within 30 seconds. Each flip is in the audit log with its reason.
      </Typography>
      <SimpleTable
        rowKey={(r) => r.ws}
        empty="Ask is switched on for no site."
        columns={[
          { key: 'name', label: 'Site' },
          { key: 'ws', label: 'Workspace', mono: true },
          { key: 'enabled', label: 'Ask', render: (r) => <ToneChip {...askSiteLine(r).state} /> },
          { key: 'changed_at', label: 'Changed', render: (r) => askSiteLine(r).changed },
          { key: 'by', label: 'By', render: (r) => askSiteLine(r).by },
          { key: 'reason', label: 'Why', render: (r) => r.reason ?? '—' },
          { key: 'act', label: '', render: (r) => (
            <Button size="small" disabled={busy || !reason.trim()} onClick={() => flip(r.ws, !r.enabled)}>
              {r.enabled ? 'Turn off' : 'Turn on'}
            </Button>
          ) },
        ]}
        rows={rows}
      />
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 1 }}>
        <TextField size="small" label="Workspace id" value={ws} onChange={(e) => setWs(e.target.value)} sx={{ minWidth: 320 }} />
        <TextField size="small" label="Why (for the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} sx={{ minWidth: 280 }} />
        <Button size="small" variant="outlined" disabled={busy || !ws.trim() || !reason.trim()} onClick={() => flip(ws, true)}>
          Switch Ask on
        </Button>
      </Stack>
      {error ? <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert> : null}
    </Section>
  );
}

AskSites.propTypes = { sites: PropTypes.arrayOf(PropTypes.object) };
