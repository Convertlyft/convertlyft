import * as React from 'react';
import { Title } from 'react-admin';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import { LoadFailed, Section, useAdminGet } from '../ReportParts';
import { endpointCounts, endpointsToLookAt, flagLine, focusFromHash, groupServices, headline, jobsToLookAt, statusChip } from '../lib/health';
import { formatAt } from '../lib/time';
import { useZone } from '../timezone';

// Health (CVL-372 S2/S5): one place for what is broken, since when, what it depends on, and the first
// thing to do. Every service in packages/db/src/service-registry.mjs, judged by the server.

function StatusChip({ status }) {
  const c = statusChip(status);
  return <Chip size="small" label={c.label} color={c.color} variant={status === 'unmeasured' ? 'outlined' : 'filled'} />;
}

function ServiceRows({ rows, focus, nameOf }) {
  return (
    <Table size="small">
      <TableHead>
        <TableRow>
          <TableCell>Status</TableCell><TableCell>Service</TableCell><TableCell>What we see</TableCell><TableCell>First thing to do</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((s) => (
          <TableRow key={s.id} id={`health-${s.id}`} selected={focus === s.id}>
            <TableCell><StatusChip status={s.status} /></TableCell>
            <TableCell>
              <Typography variant="body2" fontWeight={600}>{s.name}</Typography>
              <Typography variant="caption" color="text.secondary">{s.where}</Typography>
            </TableCell>
            <TableCell>
              <Typography variant="body2">{s.detail}</Typography>
              {s.blockedBy.length ? (
                <Typography variant="caption" color="error">{`Likely cause: ${s.blockedBy.map(nameOf).join(', ')} is broken.`}</Typography>
              ) : null}
              <Typography variant="caption" color="text.secondary" display="block">{`Measured by: ${s.check}`}</Typography>
            </TableCell>
            <TableCell><Typography variant="body2">{s.runbook}</Typography></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Endpoints({ e, zone }) {
  const look = endpointsToLookAt(e);
  return (
    <Section title={`API routes: ${endpointCounts(e.counts)}`}>
      <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1 }}>
        {e.timingAt ? `Route timing from Vercel's request logs, 24 hours to ${formatAt(e.timingAt, zone)}.` : 'No route timing recorded yet.'}
      </Typography>
      {look.routes.length === 0 ? <Typography variant="body2">No route with traffic is broken or slow.</Typography> : look.routes.map((r) => (
        <Box key={r.route} sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 0.5 }}>
          <StatusChip status={r.status} />
          <Typography variant="body2">{`${r.route} · ${r.detail}`}</Typography>
        </Box>
      ))}
      {e.notInCode.length ? (
        <Typography variant="body2" sx={{ mt: 1 }}>{`Served but not in the code: ${e.notInCode.join(', ')}`}</Typography>
      ) : null}
      <Typography variant="subtitle2" sx={{ mt: 2 }}>{`Public API and MCP, last 24 hours: ${e.operations.length} operations called`}</Typography>
      {look.operations.length === 0 ? <Typography variant="body2">No operation answered with a server error.</Typography> : look.operations.map((o) => (
        <Box key={`${o.surface}:${o.operation}`} sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 0.5 }}>
          <StatusChip status={o.status} />
          <Typography variant="body2">{`${o.surface} ${o.operation} · ${o.detail}`}</Typography>
        </Box>
      ))}
    </Section>
  );
}

// CVL-444 S51: every runtime flag, its state and its last change. Flipped by POST /api/admin/flags or one SQL update.
function Flags({ zone }) {
  const { data, failed } = useAdminGet('/api/admin/flags');
  if (failed) return <LoadFailed what="Flags" />;
  if (!data) return null;
  return (
    <Section title={`Flags: ${data.data.filter((f) => f.enabled).length} on, ${data.data.filter((f) => !f.enabled).length} off`}>
      {data.data.length === 0 ? <Typography variant="body2">No flag has a row yet: every flag reads its coded default (off).</Typography> : data.data.map((f) => (
        <Typography key={f.name} variant="body2">{flagLine(f, zone)}</Typography>
      ))}
    </Section>
  );
}

export default function Health() {
  const { zone } = useZone();
  const { data: d, failed } = useAdminGet('/api/admin/health');
  const focus = focusFromHash(typeof window === 'undefined' ? '' : window.location.hash);
  React.useEffect(() => {
    if (d && focus) document.getElementById(`health-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [d, focus]);
  const nameOf = (id) => d?.services.find((s) => s.id === id)?.name ?? id;
  const jobs = d ? jobsToLookAt(d.jobs) : [];
  return (
    <Box sx={{ p: 2 }}>
      <Title title="Health" />
      {failed ? <LoadFailed what="Health" /> : null}
      {d ? (
        <>
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 2, flexWrap: 'wrap' }}>
            <StatusChip status={d.overall} />
            <Typography variant="h6" component="p">{headline(d)}</Typography>
            <Typography variant="caption" color="text.secondary">{`Checked ${formatAt(d.at, zone)} · ${d.counts.unmeasured} not measured yet`}</Typography>
          </Box>
          {groupServices(d.services).map((g) => (
            <Section key={g.kind} title={g.title}>
              <ServiceRows rows={g.rows} focus={focus} nameOf={nameOf} />
            </Section>
          ))}
          <Section title={`Jobs: ${jobs.length} to look at, ${d.jobs.length - jobs.length} on time`}>
            {jobs.length === 0 ? <Typography variant="body2">Every registered job ran inside its window.</Typography> : jobs.map((j) => (
              <Box key={j.job} sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 0.5 }}>
                <StatusChip status={j.status} />
                <Typography variant="body2">{`${j.job} (${j.host}) · last run ${j.lastRunAt ? formatAt(j.lastRunAt, zone) : 'never'} · ${j.detail ?? ''}`}</Typography>
              </Box>
            ))}
          </Section>
          {d.endpoints ? <Endpoints e={d.endpoints} zone={zone} /> : null}
          <Flags zone={zone} />
          <Typography variant="caption" color="text.secondary">{`${d.window} · ${d.source}`}</Typography>
        </>
      ) : null}
    </Box>
  );
}
