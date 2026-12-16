import * as React from 'react';
import { Datagrid, FunctionField, List, TextField, Title, useGetRecordId, useListContext } from 'react-admin';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextInput from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { FigureCard, Grid, InternalSwitch, LoadFailed, Section, useAdminGet } from '../ReportParts';
import { adminFetch } from '../lib/api';
import { costLine, count, money, usd, workspaceKind } from '../lib/reporting';
import { formatAt } from '../lib/time';
import { useZone } from '../timezone';

// Tab 2, Workspaces (decisions doc §1.1; R17, R18). The list includes deleted sites,
// anonymised. One workspace: plan, usage meters, cost vs revenue, jobs, errors. Read
// only here (A7 adds the account actions) apart from the audited "treat as customer".

function Toolbar() {
  const { filterValues, setFilters } = useListContext();
  return (
    <Box sx={{ px: 2, pt: 1 }}>
      <InternalSwitch value={filterValues.internal ?? 'include'} onChange={(v) => setFilters({ ...filterValues, internal: v })} />
    </Box>
  );
}

export function WorkspaceList() {
  const { zone } = useZone();
  return (
    <List title="Workspaces" actions={<Toolbar />} perPage={50} disableSyncWithLocation>
      <Datagrid bulkActionButtons={false} rowClick="show">
        <TextField source="label" label="Site" />
        <FunctionField label="Kind" render={workspaceKind} />
        <FunctionField label="Plan" render={(r) => r.plan ?? 'not set'} />
        <FunctionField label="Events, 30 days" render={(r) => count(r.events_30d)} />
        <FunctionField label="Events, all time" render={(r) => count(r.events_all_time)} />
        <FunctionField label="Vendor cost, 30 UTC days" render={(r) => usd(r.cost_30d_usd)} />
        <FunctionField label={`Last event hour (${zone})`} render={(r) => (r.last_hour ? formatAt(r.last_hour, zone) : 'none')} />
        <FunctionField label="State" render={(r) => (r.deleted_at ? `deleted ${formatAt(r.deleted_at, zone)}` : r.ingest_disabled_at ? 'ingest paused' : 'live')} />
      </Datagrid>
    </List>
  );
}

function Override({ w, onDone }) {
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(null);
  const next = !w.treat_as_customer;
  const press = async () => {
    setBusy(true);
    setError(null);
    try {
      await adminFetch('/api/admin/workspaces', { method: 'POST', body: { action: 'override', workspaceId: w.id, treatAsCustomer: next, reason } });
      onDone();
    } catch (e) {
      setError(e.code ?? 'failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
      <TextInput size="small" label="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button variant="outlined" disabled={busy} onClick={press}>{next ? 'Treat as customer' : 'Stop treating as customer'}</Button>
      {error ? <Typography color="error">{`Not saved (${error}).`}</Typography> : null}
    </Box>
  );
}

export function WorkspaceShow() {
  const id = useGetRecordId();
  const { zone } = useZone();
  const { data, failed, reload } = useAdminGet(`/api/admin/workspaces?id=${encodeURIComponent(id)}`);
  const w = data?.data;
  if (failed) return <LoadFailed what="This workspace" />;
  if (!w) return null;
  const u = w.usage;
  return (
    <Box sx={{ p: 2 }}>
      <Title title={w.label ?? 'Workspace'} />
      <Typography variant="h5" component="h1">{w.label}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {`${workspaceKind(w)} · plan ${w.plan ?? 'not set'}${w.plan_interval ? ` (${w.plan_interval})` : ''} · created ${w.created_at ? formatAt(w.created_at, zone) : 'unknown'}${w.deleted_at ? ` · deleted ${formatAt(w.deleted_at, zone)}` : ''}${w.ingest_disabled_at ? ' · ingest paused' : ''}`}
      </Typography>
      {w.deleted_at ? null : <Override w={w} onDone={reload} />}
      <Section title="Usage">
        <Grid>
          <FigureCard label="Events" fig={{ value: u.events, window: u.window, source: 'admin_hourly' }} />
          <FigureCard label={u.sessionsEstimated ? 'Sessions (estimated)' : 'Sessions'} fig={{ value: u.sessions, window: u.window, source: 'admin_hourly sketches' }} />
          <FigureCard label={u.visitorsEstimated ? 'Visitors (estimated)' : 'Visitors'} fig={{ value: u.visitors, window: u.window, source: 'admin_hourly sketches' }} />
          <FigureCard label="Events, all time" fig={{ value: w.events_all_time, window: 'all time', source: 'admin_workspace_lifetime' }} />
          {w.credits ? (
            <>
              <FigureCard label="Credit balance" fig={{ value: w.credits.balance, window: 'now', source: 'credit_ledger (billing account)' }} />
              <FigureCard label="Credits spent" fig={{ value: w.credits.spent_this_month, window: 'this UTC month', source: 'credit_ledger spend rows' }} />
            </>
          ) : null}
        </Grid>
      </Section>
      <Section title="Cost vs revenue">
        {w.costByLane.length === 0 ? <Typography variant="body2">No vendor cost recorded in the last 30 UTC days.</Typography> : w.costByLane.map((c) => (
          <Typography key={`${c.lane}-${c.origin}`} variant="body2">{costLine(c)}</Typography>
        ))}
        <Typography variant="caption" color="text.secondary">last 30 UTC days · vendor_calls (before per-call records: cost columns)</Typography>
        <Typography variant="body2" sx={{ mt: 1 }}>
          {w.payments.length === 0 ? 'No payments.' : w.payments.map((p) => `${p.livemode ? '' : '[sandbox] '}${p.kind} ${money(p.total_cents, p.currency)}${Number(p.refunded_cents) ? `, refunded ${money(p.refunded_cents, p.currency)}` : ''}${p.disputed ? ', disputed' : ''}`).join(' · ')}
        </Typography>
        <Typography variant="caption" color="text.secondary">all time · payments (sandbox rows marked, never counted as revenue)</Typography>
      </Section>
      <Section title="Jobs and errors">
        <Typography variant="body2">{`${w.errors.failedJobs} failed jobs and ${count(w.errors.api5xx)} API server errors (${w.errors.window}).`}</Typography>
        {w.jobs.map((j) => (
          <Typography key={`${j.run_type}-${j.run_date}`} variant="body2" sx={{ fontFamily: 'monospace' }}>
            {`${j.run_date} ${j.run_type} ${j.status} ${usd(j.cost_usd)}${j.error ? ` — ${j.error}` : ''}`}
          </Typography>
        ))}
      </Section>
    </Box>
  );
}
