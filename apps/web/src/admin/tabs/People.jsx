import * as React from 'react';
import { Datagrid, FunctionField, List, TextField, useListContext, useRefresh } from 'react-admin';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import TextInput from '@mui/material/TextField';
import { adminFetch } from '../lib/api';
import { mfaResetResultText } from '../lib/controls';
import { TAG_KINDS, attributionLabel, kindLabel } from '../lib/reporting';
import { formatAt } from '../lib/time';
import { useZone } from '../timezone';
import { ActionForm } from './Controls';

// Tab 3, Users (decisions doc §1.1; R18) — "people" in the console's words. Search by
// address or id; sign-in providers, workspaces, last sign-in, attribution at signup
// ("unattributed" when there is no row). The tag is editable: one click, audited.

function Search() {
  const { filterValues, setFilters } = useListContext();
  const [q, setQ] = React.useState(filterValues.q ?? '');
  return (
    <Box sx={{ px: 2, pt: 1 }}>
      <TextInput size="small" label="Search address or id" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') setFilters({ q }); }} />
    </Box>
  );
}

function TagSelect({ record }) {
  const refresh = useRefresh();
  const [error, setError] = React.useState(null);
  const change = async (e) => {
    const kind = e.target.value === '' ? null : e.target.value;
    setError(null);
    try {
      await adminFetch('/api/admin/people', { method: 'POST', body: { action: 'tag', userId: record.id, kind } });
      refresh();
    } catch (err) {
      setError(err.code ?? 'failed');
    }
  };
  return (
    <Box onClick={(e) => e.stopPropagation()}>
      <Select size="small" value={record.tag ?? ''} displayEmpty onChange={change} aria-label="Tag">
        <MenuItem value="">no tag</MenuItem>
        {TAG_KINDS.map((k) => <MenuItem key={k} value={k}>{k}</MenuItem>)}
      </Select>
      {error ? <Box component="span" sx={{ color: 'error.main', ml: 1 }}>{`Not saved (${error})`}</Box> : null}
    </Box>
  );
}

// Owner ruling Q38: a customer who lost their phone and has no recovery codes gets their
// two-step sign-in reset here — super_admin, reason + tick, then a fresh authenticator code.
function ResetTwoStep({ record }) {
  const [open, setOpen] = React.useState(false);
  const [result, setResult] = React.useState(null);
  const done = (answer) => {
    setOpen(false);
    setResult(answer);
  };
  return (
    <Box onClick={(e) => e.stopPropagation()}>
      <Button size="small" color="error" onClick={() => { setResult(null); setOpen(true); }}>Reset two-step sign-in</Button>
      {result ? <Alert severity={result.notice?.sent ? 'success' : 'warning'} sx={{ mt: 1 }}>{mfaResetResultText(result)}</Alert> : null}
      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm">
        <DialogContent>
          <Box sx={{ mb: 1 }}>{record.email ?? record.id}</Box>
          <ActionForm action="mfa_reset" target={{ userId: record.id }} onDone={done} />
        </DialogContent>
      </Dialog>
    </Box>
  );
}

export default function People() {
  const { zone } = useZone();
  return (
    <List title="People" actions={<Search />} perPage={50} disableSyncWithLocation>
      <Datagrid bulkActionButtons={false} rowClick={false}>
        <TextField source="email" label="Address" emptyText="(none)" />
        <FunctionField label="Sign-in" render={(r) => (r.providers?.length ? r.providers.join(', ') : 'unknown')} />
        <FunctionField label="Workspaces" render={(r) => (r.workspaces.length ? r.workspaces.map((w) => `${w.label ?? w.id.slice(0, 8)} (${w.role})`).join(', ') : 'none')} />
        <FunctionField label={`Last sign-in (${zone})`} render={(r) => (r.last_sign_in_at ? formatAt(r.last_sign_in_at, zone) : 'never recorded')} />
        <FunctionField label="Counts as" render={kindLabel} />
        <FunctionField label="Attribution" render={(r) => attributionLabel(r.attribution)} />
        <FunctionField label="Tag" render={(r) => <TagSelect record={r} />} />
        <FunctionField label="Two-step" render={(r) => <ResetTwoStep record={r} />} />
      </Datagrid>
    </List>
  );
}
