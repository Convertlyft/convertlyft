import * as React from 'react';
import { Title } from 'react-admin';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Typography from '@mui/material/Typography';
import { FigureCard, Grid, InternalSwitch, LoadFailed, Section, useAdminGet } from '../ReportParts';
import { count, fixedCostsText, moneyList, toneColor, usd, vendorNote } from '../lib/reporting';
import { formatAt, updatedLabel } from '../lib/time';
import { useZone } from '../timezone';
import RoomSpeed from './RoomSpeed';

// Tab 1, Overview (decisions doc §1.1, §5; Q2, Q3; A11 trigger tiles). Every figure
// prints its window and source. Revenue reads "Paid plans not open / sandbox" until a
// live payment exists; Ask reads "Off (by owner)" while it is switched off. Tiles are
// amber only when the server says a real target was missed.
export const OVERVIEW_TILES = [
  { key: 'workspaces', label: 'Workspaces' },
  { key: 'billingAccounts', label: 'Billing accounts' },
  { key: 'people', label: 'People with a sign-in' },
];

function TriggerTile({ t }) {
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="body2" color="text.secondary">{t.label}</Typography>
        <Typography variant="h5" component="p" sx={{ fontVariantNumeric: 'tabular-nums', color: toneColor(t.tone) }}>
          {t.value === null ? 'Not connected' : `${count(t.value)} / ${count(t.target)}`}
        </Typography>
        <Typography variant="body2" sx={{ color: toneColor(t.tone) }}>{t.line}</Typography>
        {t.key === 'cash' ? (
          <Typography variant="body2" color="text.secondary">
            {`MRR: ${t.mrr?.value ? moneyList(t.mrr.value) : t.mrr?.source} · Vendor $ ${t.vendorMtd?.window}: ${usd(t.vendorMtd?.value)}`}
          </Typography>
        ) : null}
        <Typography variant="caption" color="text.secondary">{`Threshold: ${t.source}`}</Typography>
      </CardContent>
    </Card>
  );
}

export default function Overview() {
  const { zone } = useZone();
  const [internal, setInternal] = React.useState('include');
  const { data, failed } = useAdminGet(`/api/admin/overview${internal === 'exclude' ? '?internal=exclude' : ''}`);
  const d = data;
  return (
    <Box sx={{ p: 2 }}>
      <Title title="Overview" />
      {failed ? <LoadFailed what="The overview" /> : null}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 2 }}>
        <InternalSwitch value={internal} onChange={setInternal} />
        <Typography variant="caption" color="text.secondary">{d ? updatedLabel(d.at, zone) : ''}</Typography>
      </Box>
      {d ? (
        <>
          <Section title="Triggers">
            <Grid min={260}>{d.tiles.map((t) => <TriggerTile key={t.key} t={t} />)}</Grid>
          </Section>
          <Section title="Counts">
            <Grid>
              <FigureCard label="Workspaces" fig={d.counts.workspaces} />
              <FigureCard label="Billing accounts" fig={d.counts.billingAccounts} />
              <FigureCard label="People with a sign-in" fig={d.counts.people} />
              <FigureCard label="Sites deleted" fig={d.counts.workspacesDeleted} />
            </Grid>
          </Section>
          <Section title="Events and signups">
            <Grid>
              <FigureCard label="Events, all time" fig={d.events.allTime} line={d.events.backfilled ? null : 'Backfill not run yet: counts start at the first rollup pass.'} />
              <FigureCard label="Events, last 24 hours" fig={d.events.last24h} />
              <FigureCard label="Signups, all time" fig={d.signups.allTime} />
              <FigureCard label="People with no attribution row" fig={d.signups.unattributed} />
            </Grid>
          </Section>
          <Section title="Money">
            <Grid>
              <FigureCard label="Revenue, all time" fig={d.money.revenueAllTime} format={(v) => moneyList(v)} />
              <FigureCard label="MRR" fig={d.money.mrr} format={(v) => moneyList(v)} />
              <FigureCard label="Vendor cost" fig={d.money.vendorMtd} format={usd} line={vendorNote(d.money.vendorMtd)} />
              <FigureCard label="Fixed costs per month" fig={{ ...d.money.fixedCostsMonthly, value: fixedCostsText(d.money.fixedCostsMonthly) }} format={(v) => v} />
              <FigureCard label="Refunds" fig={d.money.refunds} />
              <FigureCard label="Disputes" fig={d.money.disputes} />
              <FigureCard label="Proposals waiting for you" fig={d.money.openProposals} />
            </Grid>
            <Typography variant="body2" color="text.secondary">
              {`Paid plans: ${d.money.paidPlansOpen ? 'open' : 'not open'} (code switch PAID_PLANS_OPEN)${d.money.paidPlansOpenedOn ? ` · opened ${d.money.paidPlansOpenedOn}` : ''}`}
            </Typography>
          </Section>
          <Section title="Health">
            <Grid>
              <FigureCard label="Rollup job" fig={{ value: d.health.rollup.outcome ?? 'never ran', window: d.health.rollup.lastRunAt ? `last run ${formatAt(d.health.rollup.lastRunAt, zone)}` : 'no run recorded', source: d.health.rollup.source }} format={(v) => v} />
              <FigureCard label="Events, last whole hour" fig={d.health.eventsLastHour} />
              <FigureCard label="Silent trackers" fig={d.health.silentTrackers} />
              <FigureCard label="Ingest paused" fig={d.health.ingestPaused} />
              <FigureCard label="Platform errors" fig={d.health.platformErrors} />
              <FigureCard label="Ask" fig={{ value: d.health.ask.value, window: 'now', source: d.health.ask.source }} format={(v) => v} />
            </Grid>
          </Section>
          <RoomSpeed />
        </>
      ) : null}
    </Box>
  );
}
