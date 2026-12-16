import * as React from 'react';
import { Title } from 'react-admin';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { formatAt } from '../lib/time';
import { usd } from '../lib/ops';
import {
  coverageText, estimatedShare, gateView, meteringRowStatus, unmeteredText, unpricedText, vendorFigure,
} from '../lib/metering';
import { useZone } from '../timezone';
import { LoadFailed, Section, SimpleTable, SourceNote, Tile, Tiles, ToneChip, UpdatedNote, useTabData } from '../ops-parts';

// Metering health (admin module A11; pricing spec §6.4, §8 step 8): per day,
// last 30 UTC days, per vendor, what the vendor says it billed against what
// vendor_calls recorded, from metering_coverage (the daily reconciliation).
// Amber carries its words; a vendor figure that could not be known says so.

const WINDOW_DAYS = 30; // the server's fixed window; useTabData sends it as ?days=

function VendorCell({ row }) {
  const f = vendorFigure(row);
  if (f.value !== null) return f.text;
  return (
    <Box>
      <Typography variant="body2" component="span">{f.text}</Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{f.reason}</Typography>
    </Box>
  );
}

export default function Metering() {
  const { zone } = useZone();
  const { data, failed } = useTabData('/api/admin/metering', WINDOW_DAYS);
  const thresholds = data?.thresholds;
  return (
    <Box sx={{ p: 2, maxWidth: 'calc(100vw - 16px)', boxSizing: 'border-box' }}>
      <Title title="Metering health" />
      {failed ? <LoadFailed what="Metering health" /> : null}
      <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="body2">Last 30 UTC days, one row per vendor per daily reconciliation run.</Typography>
        <UpdatedNote at={data?.window?.to} />
      </Box>
      {thresholds ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
          {`Amber when a run's coverage is under ${thresholds.coveragePct}% or more than $${thresholds.unmeteredUsd} went unmetered (pricing spec §6.4).`}
        </Typography>
      ) : null}

      <Section title={`Paid-plans gate: lowest coverage over the last ${data?.gate?.rows ?? 14} runs`}>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          source: metering_coverage, each paid vendor's last {data?.gate?.rows ?? 14} runs whenever they ran; runs without a vendor figure are ignored. Typesafe has no vendor figure, so no gate.
        </Typography>
        <Box sx={{ mt: 1 }}>
          <Tiles>
            {(data?.gate?.vendors ?? []).map((g) => {
              const v = gateView(g, data.gate.rows, thresholds);
              return (
                <Box key={g.vendor}>
                  <Tile label={g.label} value={v.value} note={v.note} />
                  <Box sx={{ mt: 0.5 }}><ToneChip label={v.label} tone={v.tone} /></Box>
                </Box>
              );
            })}
          </Tiles>
        </Box>
      </Section>

      {(data?.vendors ?? []).map((v) => (
        <Section key={v.vendor} title={v.label}>
          <SourceNote window={data.window} source="metering_coverage (daily reconciliation)" />
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
            {`Vendor figure: ${v.figureSource}. Recorded: vendor_calls over the same window.`}
          </Typography>
          <SimpleTable
            rowKey={(r) => r.windowEnd}
            empty="No reconciliation run in the last 30 UTC days."
            columns={[
              { key: 'day', label: 'UTC day', mono: true },
              { key: 'window', label: 'Window', render: (r) => `${formatAt(r.windowStart, zone)} to ${formatAt(r.windowEnd, zone)}` },
              { key: 'vendor', label: 'Reported by vendor', align: 'right', render: (r) => <VendorCell row={r} /> },
              { key: 'recorded', label: 'Recorded', align: 'right', render: (r) => usd(r.recordedUsd) },
              { key: 'coverage', label: 'Coverage', align: 'right', render: coverageText },
              { key: 'unmetered', label: 'Unmetered', align: 'right', render: unmeteredText },
              { key: 'estimated', label: 'Estimated share of recorded', align: 'right', render: estimatedShare },
              { key: 'calls', label: 'Calls', align: 'right' },
              { key: 'unpriced', label: 'Calls with no cost (by feature)', render: unpricedText },
              { key: 'status', label: 'Status', render: (r) => { const s = meteringRowStatus(r, thresholds); return <ToneChip label={s.label} tone={s.tone} />; } },
            ]}
            rows={v.rows}
          />
        </Section>
      ))}
    </Box>
  );
}
