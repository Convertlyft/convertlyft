import * as React from 'react';
import { Title } from 'react-admin';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { LoadFailed, Section, useAdminGet } from '../ReportParts';
import { count, seriesMax } from '../lib/reporting';
import { formatAt } from '../lib/time';
import { useZone } from '../timezone';

// Tab 6, Ingestion health (decisions doc §1.1, §5, R19): events per day in the zone the
// timezone filter picks (exact for whole-hour zones), silent trackers (events before,
// none in the last 24 hours) and paused sites.

export default function Ingestion() {
  const { zone } = useZone();
  const { data: d, failed } = useAdminGet(`/api/admin/ingestion?days=30&tz=${encodeURIComponent(zone)}`);
  const max = seriesMax(d?.series);
  return (
    <Box sx={{ p: 2 }}>
      <Title title="Ingestion health" />
      {failed ? <LoadFailed what="Ingestion health" /> : null}
      {d ? (
        <>
          {d.zoneExact ? null : <Alert severity="info" sx={{ mb: 2 }}>{`${d.zone} is not a whole number of hours from UTC, so these days are approximate.`}</Alert>}
          <Section title="Events per day">
            {d.series.length === 0 ? <Typography variant="body2">No events in this window.</Typography> : d.series.map((s) => (
              <Box key={s.day} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Typography variant="body2" sx={{ width: 100, fontVariantNumeric: 'tabular-nums' }}>{s.day}</Typography>
                <Box sx={{ height: 10, bgcolor: 'primary.main', width: `${(Number(s.events) / max) * 60}%` }} />
                <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>{count(s.events)}</Typography>
              </Box>
            ))}
            <Typography variant="caption" color="text.secondary">{`${d.window} · ${d.source}`}</Typography>
          </Section>
          <Section title={`Sites: ${d.silent} silent, ${d.neverReceived} never received, ${d.paused} paused`}>
            {d.sites.map((s) => (
              <Typography key={s.id} variant="body2">
                {`${s.label}: ${s.silent ? 'silent for a day' : s.never_received ? 'nothing received yet' : 'receiving'}${s.ingest_disabled_at ? ' · ingest paused' : ''} · ${count(s.events_24h)} events in 24 h · last event hour ${s.last_hour ? formatAt(s.last_hour, zone) : 'none'}`}
              </Typography>
            ))}
            <Typography variant="caption" color="text.secondary">
              {`Rollup: last run ${d.rollup ? `${formatAt(d.rollup.ran_at, zone)} (${d.rollup.outcome})` : 'not recorded'} · hourly watermark ${d.state?.hourly_wm ? formatAt(d.state.hourly_wm, zone) : 'not set'} · backfill ${d.state?.backfilled_at ? formatAt(d.state.backfilled_at, zone) : 'not run'}`}
            </Typography>
          </Section>
        </>
      ) : null}
    </Box>
  );
}
