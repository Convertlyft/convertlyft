import * as React from 'react';
import { Title } from 'react-admin';
import Box from '@mui/material/Box';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { usd } from '../lib/ops';
import { LoadFailed, Section, SimpleTable, useDays, useTabData, WindowPicker } from '../ops-parts';

// Cost of actions (SEO marginal gains S2c; owner ruling 2026-10-15, grill Q15): what ONE action
// really costs us — a brief, a crawl, a rank check — from vendor_calls tied to an action (0330),
// platform-wide or one site. Charged is what the accounts paid (credits, rounded once per action);
// absorbed is what we paid and charged nobody (background work).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIND_WORDS = {
  plan: 'Brief (writing plan)', crawl: 'Crawl', 'rank-check': 'Rank check', research: 'Keyword research',
  'ai-visibility': 'AI visibility', background: 'Background (never pressed)',
};
const cost = (n) => (n === null || n === undefined ? '—' : usd(n));
const credits = (n) => `${Math.ceil((n ?? 0) * 3000).toLocaleString('en-US')} cr`;

export default function CostOfActions() {
  const [days, setDays] = useDays();
  const [ws, setWs] = React.useState('');
  const filter = UUID.test(ws.trim()) ? { ws: ws.trim() } : {};
  const { data, failed } = useTabData('/api/admin/cost-of-actions', days, filter);
  return (
    <Box sx={{ p: 2, maxWidth: 'calc(100vw - 16px)', boxSizing: 'border-box' }}>
      <Title title="Cost of actions" />
      {failed ? <LoadFailed what="Cost of actions" /> : null}
      <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <WindowPicker days={days} onChange={setDays} />
        <TextField size="small" label="One site (workspace id)" value={ws} onChange={(e) => setWs(e.target.value)}
          error={ws.trim() !== '' && !UUID.test(ws.trim())} sx={{ minWidth: 320 }} />
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        {data?.source ?? ''}{data?.from ? ` · from ${data.from} (UTC)` : ''}
      </Typography>
      <Section title={filter.ws ? 'One site' : 'Every site'}>
        <SimpleTable
          rowKey={(r) => r.kind}
          empty="No action tied to its vendor calls in this window yet."
          columns={[
            { key: 'kind', label: 'Action', render: (r) => KIND_WORDS[r.kind] ?? r.kind },
            { key: 'actions', label: 'Count', align: 'right' },
            { key: 'typical', label: 'Typical', align: 'right', render: (r) => `${cost(r.typicalUsd)} · ${credits(r.typicalUsd)}` },
            { key: 'p90', label: '1 in 10', align: 'right', render: (r) => `${cost(r.p90Usd)} · ${credits(r.p90Usd)}` },
            { key: 'max', label: 'Dearest', align: 'right', render: (r) => cost(r.maxUsd) },
            { key: 'cost', label: 'Our cost', align: 'right', render: (r) => cost(r.costUsd) },
            { key: 'charged', label: 'Charged', align: 'right', render: (r) => `${r.chargedCredits.toLocaleString('en-US')} cr` },
            { key: 'absorbed', label: 'Absorbed', align: 'right', render: (r) => cost(r.absorbedUsd) },
            { key: 'sites', label: 'Sites', align: 'right', render: (r) => r.workspaces },
          ]}
          rows={data?.kinds ?? []}
        />
      </Section>
    </Box>
  );
}
