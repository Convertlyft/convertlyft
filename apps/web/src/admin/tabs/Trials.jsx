import * as React from 'react';
import { Title } from 'react-admin';
import Box from '@mui/material/Box';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { adminFetch } from '../lib/api';
import { usd } from '../lib/ops';
import { LoadFailed, Section, SimpleTable } from '../ops-parts';

// Trials & limits (CVL-388 S40, owner packaging brief #739): one UTC month of trial starts, trial → paid by
// day 14 and 30, re-offers, accounts per plan, limit alerts sent and acted on, and what the free accounts
// cost. Every rate shows its two counts; a rate with nothing to divide by says "—", never 0%.

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const pct = (p) => (p === null || p === undefined ? '—' : `${p}%`);
const of = (r) => `${r.paid} of ${r.eligible} (${pct(r.percent)})`;
const KIND = { meter_near: '80% reached', meter_over: 'Limit reached' };
// S40 (0442): the re-offer's acceptance, "—" until any account was shown one (the offer is dark until CVL_REVERSE_TRIAL).
export const accepted = (r) => (r.offered === 0 ? '— (no offers shown yet)' : `${r.accepted} of ${r.offered} (${pct(r.percent)})`);
const DEEP = 100;
/** One depth's month: vendor + estimated USD, and its calls. "—" when no rank check at that depth ran. */
export const depthCost = (rows, depth) => {
  const x = rows.find((r) => r.depth === depth);
  return x ? `${usd(x.vendorUsd + x.estimatedUsd)} · ${x.calls.toLocaleString('en-US')} calls${x.unpriced ? ` (${x.unpriced} unpriced)` : ''}` : '— (none this month)';
};

export default function Trials() {
  const [month, setMonth] = React.useState(new Date().toISOString().slice(0, 7));
  const [state, setState] = React.useState({ data: null, failed: false });
  React.useEffect(() => {
    if (!MONTH_RE.test(month)) return undefined;
    let live = true;
    adminFetch(`/api/admin/trials?month=${month}`)
      .then((data) => live && setState({ data, failed: false }))
      .catch(() => live && setState({ data: null, failed: true }));
    return () => { live = false; };
  }, [month]);
  const d = state.data;
  return (
    <Box sx={{ p: 2, maxWidth: 'calc(100vw - 16px)', boxSizing: 'border-box' }}>
      <Title title="Trials & limits" />
      {state.failed ? <LoadFailed what="Trials & limits" /> : null}
      <TextField size="small" label="UTC month (YYYY-MM)" value={month} onChange={(e) => setMonth(e.target.value)} error={!MONTH_RE.test(month)} />
      {d ? (
        <>
          <Section title="Trials">
            <SimpleTable
              rowKey={(r) => r.label}
              columns={[{ key: 'label', label: 'Figure' }, { key: 'value', label: 'Count', align: 'right' }, { key: 'source', label: 'Source' }]}
              rows={[
                { label: 'Pro trials started', value: d.trials.reverse, source: d.sources.trials },
                { label: 'Re-offers started', value: d.trials.reoffer, source: d.sources.trials },
                { label: `Re-offers taken within ${d.reoffers.acceptDays} days of being shown`, value: accepted(d.reoffers), source: d.sources.reoffers },
                { label: 'Paid within 14 days', value: of(d.paid14), source: `${d.sources.paid} (trials at least 14 days old)` },
                { label: 'Paid within 30 days', value: of(d.paid30), source: `${d.sources.paid} (trials at least 30 days old)` },
                { label: 'Paying accounts now', value: `${d.accounts.paying} of ${d.accounts.total} (${pct(d.accounts.paidPercent)})`, source: d.sources.accounts },
              ]}
            />
          </Section>
          <Section title="Limit alerts">
            <SimpleTable
              rowKey={(r) => `${r.kind}:${r.when}`}
              empty="No limit alert sent this month."
              columns={[
                { key: 'kind', label: 'Alert', render: (r) => KIND[r.kind] ?? r.kind },
                { key: 'when', label: 'At the alert', render: (r) => (r.when === 'paying' ? 'Paying' : 'Free') },
                { key: 'sent', label: 'Emails sent', align: 'right' },
                { key: 'accounts', label: 'Accounts', align: 'right' },
                { key: 'acted', label: 'Took a paid plan within 7 days', align: 'right', render: (r) => (r.acted === null ? 'not tracked' : `${r.acted} of ${r.accounts}`) },
              ]}
              rows={d.limitAlerts}
            />
            <Typography variant="caption" color="text.secondary">{d.sources.limitAlerts}</Typography>
          </Section>
          <Section title="What the free accounts cost">
            <SimpleTable
              rowKey={(r) => r.label}
              columns={[{ key: 'label', label: 'Figure' }, { key: 'value', label: 'Value', align: 'right' }]}
              rows={[
                { label: 'Accounts on Free now', value: d.freeCost.accounts.toLocaleString('en-US') },
                { label: 'Vendor-reported cost', value: usd(d.freeCost.vendorUsd) },
                { label: 'Estimated cost', value: usd(d.freeCost.estimatedUsd) },
                { label: 'Per free account', value: d.freeCost.perAccountUsd === null ? '—' : usd(d.freeCost.perAccountUsd) },
                { label: 'Visits', value: d.freeCost.visits.toLocaleString('en-US') },
              ]}
            />
            <Typography variant="caption" color="text.secondary">{d.sources.freeCost}</Typography>
          </Section>
          <Section title="Rank checks this month">
            <SimpleTable
              rowKey={(r) => r.label}
              columns={[{ key: 'label', label: 'Figure' }, { key: 'value', label: 'Cost', align: 'right' }]}
              rows={[
                { label: 'Deep-rank checks (positions 11–100, every 2 weeks)', value: depthCost(d.rankCost, DEEP) },
                { label: 'Top-10 checks', value: depthCost(d.rankCost, 10) },
              ]}
            />
            <Typography variant="caption" color="text.secondary">{d.sources.rankCost}</Typography>
          </Section>
          <Typography variant="caption" color="text.secondary">{d.window}{d.internal === 'exclude' ? ' · internal accounts left out' : ' · all accounts'}</Typography>
        </>
      ) : null}
    </Box>
  );
}
