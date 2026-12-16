import * as React from 'react';
import { Datagrid, FunctionField, List, TextField, TopToolbar } from 'react-admin';
import Button from '@mui/material/Button';
import { formatAt } from '../lib/time';
import { useZone } from '../timezone';

// Tab 13, Audit log: who, what, when, IP, and the CSV of every row (decisions
// doc §1.1, §7). Read only — admin_audit is append-only in the database.

function Actions() {
  // A plain download: same origin, the session cookie rides, and the export is audited server-side.
  return (
    <TopToolbar>
      <Button href="/api/admin/audit?format=csv" variant="outlined" size="small">
        Download CSV
      </Button>
    </TopToolbar>
  );
}

export function whoOf(row) {
  if (row.actor_email) return row.actor_email;
  if (row.redacted_at) return '(redacted)';
  return row.actor_id ?? '—';
}

export default function AuditLog() {
  const { zone } = useZone();
  return (
    <List title="Audit log" actions={<Actions />} perPage={50} sort={{ field: 'at', order: 'DESC' }}>
      <Datagrid bulkActionButtons={false} rowClick={false}>
        <FunctionField label={`When (${zone})`} render={(r) => formatAt(r.at, zone)} />
        <FunctionField label="Who" render={whoOf} />
        <TextField source="action" label="What" />
        <TextField source="outcome" label="Outcome" />
        <FunctionField label="Target" render={(r) => (r.target_type ? `${r.target_type} ${r.target_id ?? ''}` : '')} />
        <TextField source="reason" label="Reason" emptyText="" />
        <TextField source="ip" label="IP" emptyText="" />
      </Datagrid>
    </List>
  );
}
