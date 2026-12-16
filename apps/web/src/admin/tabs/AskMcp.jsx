import * as React from 'react';
import { Title } from 'react-admin';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { askCostView, askStatus, auditSourceText, callSplit, usd } from '../lib/ops';
import { useZone } from '../timezone';
import AskSites from './AskSites';
import AskRunner from './AskRunner';
import McpUsage from './McpUsage';
import {
  LoadFailed, Section, SimpleTable, SourceNote, Tile, Tiles, ToneChip, UpdatedNote, WindowPicker, useDays, useTabData,
} from '../ops-parts';

// Tab 9, Ask & MCP (decisions §1.1, Q11): turns, refusals and entry from
// ask_turns (never the question or answer), MCP tool calls and their client
// from api_audit. Ask switched off reads "Off (by owner)" — a decision, never
// an outage. Cost per turn comes from vendor_calls (metering lane, 0265).

export default function AskMcp() {
  const { zone } = useZone();
  const [days, setDays] = useDays();
  const { data, failed } = useTabData('/api/admin/ask', days);
  const status = askStatus(data?.ask);
  const turns = data?.turns;
  const mcp = data?.mcp;
  const cost = data ? askCostView(data.cost, zone) : null;
  return (
    <Box sx={{ p: 2, maxWidth: 'calc(100vw - 16px)', boxSizing: 'border-box' }}>
      <Title title="Ask & MCP" />
      {failed ? <LoadFailed what="Ask & MCP" /> : null}
      <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <WindowPicker days={days} onChange={setDays} />
        <Typography variant="body2">Ask:</Typography>
        {data ? <ToneChip label={status.label} tone={status.tone} /> : null}
        {data ? <Typography variant="caption" color="text.secondary">{status.note}</Typography> : null}
        <UpdatedNote at={data?.window?.to} />
      </Box>

      <Section title="Ask turns">
        <SourceNote window={data?.window} source="ask_turns" />
        <Box sx={{ mt: 1 }}>
          <Tiles>
            <Tile label="Turns" value={turns?.total} />
            <Tile label="Refused" value={turns?.refusals.total} />
            <Tile label="Cost per turn" value={cost?.value} note={cost?.note} />
          </Tiles>
        </Box>
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, mt: 2 }}>
          <Box>
            <Typography variant="subtitle2">By status</Typography>
            <SimpleTable rowKey={(r) => r.status} columns={[{ key: 'status', label: 'Status' }, { key: 'turns', label: 'Turns', align: 'right' }]} rows={turns?.byStatus} />
          </Box>
          <Box>
            <Typography variant="subtitle2">By where it was asked</Typography>
            <SimpleTable rowKey={(r) => r.entry} columns={[{ key: 'entry', label: 'Entry' }, { key: 'turns', label: 'Turns', align: 'right' }]} rows={turns?.byEntry} />
          </Box>
        </Box>
        <Typography variant="subtitle2" sx={{ mt: 2 }}>Ask vendor calls</Typography>
        <SourceNote window={data?.window} source="vendor_calls (one row per call to the model vendor)" />
        <SimpleTable
          rowKey={(r) => r.feature}
          empty="No Ask vendor call in this window."
          columns={[
            { key: 'feature', label: 'Feature', mono: true, render: (r) => (r.feature === 'ask-guide' ? 'ask-guide (no site, platform cost)' : r.feature) },
            { key: 'calls', label: 'Calls', align: 'right' },
            { key: 'vendorUsd', label: 'Reported by vendor', align: 'right', render: (r) => usd(r.vendorUsd) },
            { key: 'estimatedUsd', label: 'Estimated', align: 'right', render: (r) => usd(r.estimatedUsd) },
            { key: 'unpriced', label: 'Calls with no cost reported', align: 'right' },
          ]}
          rows={data?.cost?.features}
        />
        <Typography variant="subtitle2" sx={{ mt: 2 }}>Refusals, by the line the person saw (top 10)</Typography>
        <SimpleTable rowKey={(r) => r.refusal} empty="No refused turn in this window." columns={[{ key: 'refusal', label: 'Refusal' }, { key: 'turns', label: 'Turns', align: 'right' }]} rows={turns?.refusals.top} />
        <Typography variant="subtitle2" sx={{ mt: 2 }}>By UTC day</Typography>
        <SimpleTable rowKey={(r) => r.day} columns={[{ key: 'day', label: 'UTC day', mono: true }, { key: 'turns', label: 'Turns', align: 'right' }, { key: 'refused', label: 'Refused', align: 'right' }]} rows={turns?.byDay} />
      </Section>

      <AskSites sites={data?.askSites} />
      <AskRunner runner={data?.runner} />

      <Section title="MCP tool calls">
        <SourceNote window={data?.window} source={`${auditSourceText(mcp?.sources)}, surface mcp`} />
        <Box sx={{ mt: 1 }}>
          <Tiles>
            <Tile label="Calls" value={mcp?.totals.calls} />
            <Tile label="Refused (4xx)" value={mcp?.totals.s4xx} />
            <Tile label="Failed (5xx)" value={mcp?.totals.s5xx} />
          </Tiles>
        </Box>
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, mt: 2 }}>
          <Box>
            <Typography variant="subtitle2">By tool</Typography>
            <SimpleTable rowKey={(r) => r.operation} columns={[{ key: 'operation', label: 'Tool', mono: true }, { key: 'split', label: 'Calls', render: callSplit }]} rows={mcp?.byTool} />
          </Box>
          <Box>
            <Typography variant="subtitle2">By client</Typography>
            <SimpleTable
              rowKey={(r) => `${r.client_id} ${r.consumer}`}
              columns={[
                { key: 'client_id', label: 'OAuth client', mono: true, render: (r) => r.client_id ?? 'none (token not minted by OAuth)' },
                { key: 'consumer', label: 'Consumer', render: (r) => r.consumer ?? 'not recorded' },
                { key: 'calls', label: 'Calls', align: 'right' },
              ]}
              rows={mcp?.byClient}
            />
          </Box>
        </Box>
      </Section>

      <McpUsage />
    </Box>
  );
}
