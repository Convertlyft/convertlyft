import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import BillingTiers from './BillingTiers';
import PlanMeters from './billing/PlanMeters';
import AutoScaleCard from './billing/AutoScaleCard';
import ReofferCard from './billing/ReofferCard';
import PromoRedeem, { OverrideChip } from './PromoRedeem';
import UsagePanel from './UsagePanel';
import { SEVERITIES } from '../internals/severity';
import { connectCall } from '../internals/connect-call';
import { sendAdsPurchase } from '../internals/signup-event';
import {
  CHANGE_PENDING_LINE,
  CHANGE_UNCONFIRMED_LINE,
  OWNER_ONLY_LINE,
  changeLandedLine,
  checkoutOutcome,
  checkoutRefusal,
  mayChange,
  planHeadline,
  portalRefusal,
} from '../internals/billing-logic';
import { KEPT_LINE, downgradeRefusal, paymentFailedLine, scheduledLine } from '../internals/plans-logic';

// PLANS & BILLING (pricing spec §5.1, §5.3, §5.4) — Settings → Plans & billing.
//
// EVERY FIGURE COMES OFF `/connect/billing`: the plan, the meters and the
// month's allowances, the plan that fits the last 30 days, the lineup and its
// step ladder. CVL-448 (a): credits are a hidden cost meter — no packs, credit
// prices or credit history on this page. Sent rather than typed here for
// the reason `billing-payload.ts` records at length: this bundle cannot import
// `@convertlyft/db`, so a table typed over here would be a second copy nothing
// compares to the first. The reading of those figures is in
// `internals/billing-logic.js` and `internals/plans-logic.js`, vitest-seamed.
// This file stays mechanical: it fetches, holds state, and lays the cards out.

const REFRESH_ON = ['done', 'cancelled'];

export default function BillingGrid({ ws, wsName, params }) {
  const [data, setData] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [busy, setBusy] = React.useState('');
  const [refusal, setRefusal] = React.useState(null);
  // A plan change in flight: Stripe accepted it, the webhook lands it.
  const [notice, setNotice] = React.useState(null);
  // CVL-388 S36b/S37: the offer card stays to say the trial started, after the re-read no longer offers it.
  const [reofferTaken, setReofferTaken] = React.useState(false);

  const outcome = checkoutOutcome(params);

  const load = React.useCallback(async () => {
    const res = await connectCall(`/connect/billing?ws=${ws}`);
    if (res.status === 200) {
      setData(res.body);
      setError(null);
      return res.body;
    }
    setError(res.status === 0 ? 'service_down' : res.body?.error ?? 'unreadable');
    return null;
  }, [ws]);

  React.useEffect(() => {
    setData(null);
    setRefusal(null);
    setNotice(null);
    load();
  }, [ws, load]);

  // Coming back from Stripe: the plan on file is the thing that confirms a payment,
  // so the room re-reads it rather than trusting the redirect it was handed.
  React.useEffect(() => {
    if (outcome && REFRESH_ON.includes(outcome.kind)) load();
  }, [outcome?.kind, load]); // eslint-disable-line react-hooks/exhaustive-deps

  // Google Ads Purchase (owner, 2026-10-23): the amount Stripe charged, never the redirect's word for it.
  React.useEffect(() => {
    if (outcome?.kind !== 'done') return;
    connectCall(`/connect/billing/checkout-session?ws=${ws}&id=${encodeURIComponent(outcome.session)}`).then((res) => {
      if (res.status === 200 && res.body?.ok) sendAdsPurchase(res.body);
    });
  }, [outcome?.session]); // eslint-disable-line react-hooks/exhaustive-deps

  const buy = async (purchase, label) => {
    setBusy(label);
    setRefusal(null);
    // A4 (R7 D): the price book version these figures came from; a stale one is refused 409.
    const res = await connectCall('/connect/billing/checkout', {
      method: 'POST',
      body: { ws, ...purchase, price_version: data?.price_version ?? null },
    });
    setBusy('');
    if (res.status === 200 && res.body?.url) {
      window.location.href = res.body.url;
      return;
    }
    if (res.body?.error === 'price_changed') await load();
    setRefusal(checkoutRefusal(res.body));
  };

  // Stripe accepted a plan change. The tier is written by the WEBHOOK, not by
  // the route, so the room re-reads the meter until the payload says the new
  // plan is on file — never "done" off the press.
  const changed = async (plan, interval) => {
    setNotice(CHANGE_PENDING_LINE);
    for (let i = 0; i < 8; i += 1) {
      const body = await load(); // eslint-disable-line no-await-in-loop
      if (body?.plan?.key === plan && body?.plan?.interval === interval) {
        setNotice(changeLandedLine(body.plan));
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500)); // eslint-disable-line no-await-in-loop
    }
    setNotice(CHANGE_UNCONFIRMED_LINE);
  };

  // The downgrade route scheduled a cheaper tier for the period end (spec
  // §5.6): say what, re-read the meter so the plan card shows it.
  const scheduled = async (pending) => {
    setNotice(scheduledLine(data?.plan, pending, data?.tiers));
    await load();
  };

  // "Keep my plan": the schedule is released or the cancel undone (route), and
  // the plan card reads as it did. Re-read rather than assume.
  const keep = async () => {
    setBusy('keep');
    setRefusal(null);
    const res = await connectCall('/connect/billing/keep', { method: 'POST', body: { ws } });
    setBusy('');
    if (res.status === 200) {
      setNotice(KEPT_LINE);
      await load();
      return;
    }
    setRefusal(downgradeRefusal(res.body));
  };

  // Stripe's own page for invoices, the card and cancelling. Offered only when
  // the payload says a customer is on file, so this never opens onto a 409.
  const openPortal = async () => {
    setBusy('portal');
    setRefusal(null);
    const res = await connectCall('/connect/billing/portal', { method: 'POST', body: { ws } });
    setBusy('');
    if (res.status === 200 && res.body?.url) {
      window.location.href = res.body.url;
      return;
    }
    setRefusal(portalRefusal(res.body));
  };

  // Auto-scale reads the month's allowances, so it shows only where the payload carries them.
  const hasAllowances = data?.allowances != null;
  // Owner-only money actions (2026-10-16): a seat that may only read gets the figures and one sentence.
  const canChange = mayChange(data);
  const canPortal = canChange && Boolean(data?.payment?.connected && data?.payment?.customer_on_file);
  // Spec §5.7: the grace banner, with the one door that fixes it (the card on Stripe's page).
  const failedLine = paymentFailedLine(data?.payment);

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ mb: 0.5 }}>
        Plans &amp; billing — {wsName}
      </Typography>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2 }}>
        What this account is on, what it has used this month, what the plans include, and what a press
        would buy. Every number here is the one the server publishes — nothing on this page is a second
        copy of it.
      </Typography>

      {outcome && (
        <Card variant="outlined" sx={{ mb: 2, borderColor: outcome.kind === 'done' ? SEVERITIES.win.ink : SEVERITIES.info.ink }}>
          <CardContent>
            <Typography variant="body2">{outcome.line}</Typography>
          </CardContent>
        </Card>
      )}

      {notice && (
        <Card variant="outlined" sx={{ mb: 2, borderColor: SEVERITIES.win.ink }}>
          <CardContent>
            <Typography variant="body2">{notice}</Typography>
          </CardContent>
        </Card>
      )}

      {error === 'service_down' && (
        <Card variant="outlined" sx={{ mb: 2, borderColor: SEVERITIES.warn.ink }}>
          <CardContent>
            <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink }}>
              The connect service isn&apos;t answering, so there is nothing to read here right now.
              Nothing has changed about your plan — this page just cannot reach the
              part of Convertlyft that holds them.
            </Typography>
          </CardContent>
        </Card>
      )}

      {error && error !== 'service_down' && (
        <Card variant="outlined" sx={{ mb: 2 }}>
          <CardContent>
            <Typography variant="body2">
              This account cannot read billing for this site. Sign in as its owner, or as a seat with
              the billing right, and try again.
            </Typography>
          </CardContent>
        </Card>
      )}

      {refusal && (
        <Card variant="outlined" sx={{ mb: 2, borderColor: SEVERITIES.warn.ink }}>
          <CardContent>
            <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink }}>{refusal}</Typography>
          </CardContent>
        </Card>
      )}

      {failedLine && (
        <Card variant="outlined" sx={{ mb: 2, borderColor: SEVERITIES.warn.ink }}>
          <CardContent>
            <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink }}>{failedLine}</Typography>
            {canPortal && (
              <Button size="small" variant="outlined" sx={{ mt: 1 }} disabled={busy !== ''} onClick={openPortal}>
                {busy === 'portal' ? 'Opening…' : 'Update your card on Stripe'}
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {data && (
        <Stack spacing={2}>
          {!canChange && (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{OWNER_ONLY_LINE}</Typography>
          )}
          {/* CVL-388 S36b/S37: 14 more days of Pro, when the server says the offer is open (the re-offer email links here). */}
          {canChange && (data.reoffer?.available || reofferTaken) && <ReofferCard ws={ws} onTaken={() => { setReofferTaken(true); load(); }} />}
          {/* Admin A3: a promo code redeemed here lands as a plan override; the plan card wears its chip. */}
          {canChange && <PromoRedeem ws={ws} onApplied={load} />}
          {/* ---------------- the plan, the meters, the fit ---------------- */}
          <PlanMeters
            data={data}
            headline={planHeadline(data)}
            busy={busy}
            canPortal={canPortal}
            onPortal={openPortal}
            onKeep={keep}
            overrideChip={<OverrideChip override={data.plan_override} />}
          />

          {/* ---------------- the picker ---------------- */}
          {canChange && data.tiers?.length > 0 && (
            <BillingTiers
              ws={ws}
              data={data}
              busy={busy}
              setBusy={setBusy}
              setRefusal={setRefusal}
              buy={buy}
              onChanged={changed}
              onScheduled={scheduled}
            />
          )}

          {hasAllowances && canChange && <AutoScaleCard ws={ws} autoScale={data.auto_scale ?? null} />}
          {/* The day's limit, research and tool answers (Agent Surface S11); the
              meters are above, so the panel skips them. */}
          <UsagePanel ws={ws} showMeters={false} />

          {!data.payment?.connected && (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Card payments are not switched on yet, so nothing here can be bought
              yet. The prices and plans above are still what they will cost.
            </Typography>
          )}
        </Stack>
      )}
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

BillingGrid.propTypes = {
  params: PropTypes.object,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
