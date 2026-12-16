import * as React from 'react';
import { Title } from 'react-admin';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { WEBHOOK_STATUSES, emailStatus, emailTiles } from '../lib/ops';
import { formatAt } from '../lib/time';
import {
  LoadFailed, Section, SimpleTable, SourceNote, Tile, Tiles, ToneChip, UpdatedNote, WindowPicker, useDays, useTabData,
} from '../ops-parts';
import { useZone } from '../timezone';

// Tab 14, Email (decisions §1.1, §9 email_log): sends, delivered, bounced and
// complained, by lane, with masked recipients only. The digest's own log is
// shown beside it (it records skips email_log never sees). Read only.

export default function Email() {
  const { zone } = useZone();
  const [days, setDays] = useDays();
  const { data, failed } = useTabData('/api/admin/email', days);
  const email = data?.email;
  const digest = data?.digest;
  const tiles = emailTiles(email?.totals, email?.webhookConfigured);
  return (
    <Box sx={{ p: 2, maxWidth: 'calc(100vw - 16px)', boxSizing: 'border-box' }}>
      <Title title="Email" />
      {failed ? <LoadFailed what="Email" /> : null}
      <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <WindowPicker days={days} onChange={setDays} />
        <UpdatedNote at={data?.window?.to} />
      </Box>
      {email && !email.webhookConfigured ? (
        <Alert severity="warning" sx={{ mt: 2 }}>
          Delivery, bounce and complaint events are not arriving: the Resend webhook secret is not set (owner step). Sends and failures are still recorded.
        </Alert>
      ) : null}

      <Section title="Sends">
        <SourceNote window={data?.window} source="email_log (one row per send; its status moves forward with each Resend event)" />
        {email?.firstRecorded ? (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
            {`Recorded since ${formatAt(email.firstRecorded, zone)}.`}
          </Typography>
        ) : null}
        <Box sx={{ mt: 1 }}>
          <Tiles>
            {data ? tiles.map((t) => <Tile key={t.key} label={t.label} value={t.value} note={t.note} />) : null}
          </Tiles>
        </Box>
        <Typography variant="subtitle2" sx={{ mt: 2 }}>By lane</Typography>
        <SimpleTable
          rowKey={(r) => r.lane}
          columns={[
            { key: 'lane', label: 'Lane', mono: true },
            { key: 'sends', label: 'Sends', align: 'right' },
            { key: 'delivered', label: 'Delivered', align: 'right' },
            { key: 'bounced', label: 'Bounced', align: 'right' },
            { key: 'complained', label: 'Complained', align: 'right' },
            { key: 'failed', label: 'Failed to send', align: 'right' },
          ].filter((c) => email?.webhookConfigured || !WEBHOOK_STATUSES.includes(c.key))}
          rows={email?.byLane}
        />
        <Typography variant="subtitle2" sx={{ mt: 2 }}>Latest sends (newest 100, recipients masked)</Typography>
        <SimpleTable
          columns={[
            { key: 'sent_at', label: `Sent (${zone})`, mono: true, render: (r) => formatAt(r.sent_at, zone) },
            { key: 'lane', label: 'Lane', mono: true },
            { key: 'recipient_masked', label: 'To (masked)', mono: true },
            { key: 'status', label: 'Status', render: (r) => { const s = emailStatus(r.status); return <ToneChip label={s.label} tone={s.tone} />; } },
            { key: 'last_event_at', label: `Last event (${zone})`, mono: true, render: (r) => (r.last_event_at ? formatAt(r.last_event_at, zone) : '') },
            { key: 'error', label: 'Error', mono: true },
          ]}
          rows={email?.recent}
        />
      </Section>

      <Section title="Digest log">
        <SourceNote window={data?.window} source="digest_email_log (each digest attempt, including skips)" />
        <SimpleTable
          rowKey={(r) => `${r.edition} ${r.status}`}
          columns={[{ key: 'edition', label: 'Edition' }, { key: 'status', label: 'Status', mono: true }, { key: 'rows', label: 'Attempts', align: 'right' }]}
          rows={digest?.byStatus}
        />
        <Typography variant="subtitle2" sx={{ mt: 2 }}>Latest attempts (newest 50, recipients masked)</Typography>
        <SimpleTable
          columns={[
            { key: 'attempted_at', label: `When (${zone})`, mono: true, render: (r) => formatAt(r.attempted_at, zone) },
            { key: 'edition', label: 'Edition' },
            { key: 'period_end', label: 'Period end', mono: true },
            { key: 'recipient_masked', label: 'To (masked)', mono: true },
            { key: 'status', label: 'Status', mono: true },
            { key: 'error', label: 'Error', mono: true },
          ]}
          rows={digest?.recent}
        />
      </Section>
    </Box>
  );
}
