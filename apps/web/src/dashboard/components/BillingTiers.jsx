import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../internals/severity';
import { dollars } from '../internals/promo-logic';
import CheckoutPromo from './CheckoutPromo';
import { connectCall } from '../internals/connect-call';
import { EARLY_ACCESS_LINE, changeRefusal, historyLine, planPurchase, replayLine, tierAction, tierPriceLine } from '../internals/billing-logic';
import {
  aboveTopLine,
  allowanceLines,
  changeSummary,
  downgradeRefusal,
  everythingPlus,
  limitAsk,
  limitBody,
  limitPrefill,
  openingPick,
  scaleStepAction,
  shortCount,
  sliderMarks,
  stepIndex,
  stepNote,
  tierAtStep,
} from '../internals/plans-logic';
import ChangeSummary from './billing/ChangeSummary';
import { planPickFromHash } from '../internals/plan-pick';
import DowngradeDialog from './billing/DowngradeDialog';
import MonthlyLimitField from './billing/MonthlyLimitField';

// THE PLAN PICKER (pricing spec §5.1, §4.3): one card per tier sold — Free,
// Pro, Scale — plus the legacy tier on file, flagged. The Scale card carries
// the visits slider; price, allowances and pages follow the step. Each card says
// its three allowances as plain numbers, its replay promise, and "Everything
// in X, plus:" what grows. One button per card does the one thing true for
// it: Choose (nothing on file — a Stripe Checkout), Upgrade (a dearer tier or
// a bigger step — the subscription on file is re-priced), Switch to yearly /
// monthly. `tierAction` and `scaleStepAction` decide and are vitest-seamed;
// this file stays mechanical.
//
// A change writes nothing here and nothing on the route: Stripe re-prices the
// subscription and its webhook records the tier. So after a 200 the room is
// told to re-read the meter (`onChanged`) rather than trusting the press.
//
// Step 5: a press that charges first opens the CHANGE SUMMARY rail (new cost,
// what changes, what is charged when) and fires on its button; a cheaper tier
// opens the DOWNGRADE dialog (survey → consequences → keep or downgrade), and
// the route schedules it with Stripe for the period end (`onScheduled`).

const PRESSABLE = ['buy', 'upgrade', 'switch', 'downgrade'];
const num = (v) => Number(v).toLocaleString('en-US');

export default function BillingTiers({ ws, data, busy, setBusy, setRefusal, buy, onChanged, onScheduled }) {
  // The toggle starts on what is on file, so the current card reads "Current
  // plan" rather than offering a switch nobody asked for; yearly otherwise,
  // like the pricing page ("annual · 2 months free").
  // Q35: a plan picked on /pricing (#/billing?plan=…) opens on its interval, step and change summary.
  const [opening] = React.useState(() => openingPick(data, planPickFromHash(window.location.hash)));
  const [billingInterval, setBillingInterval] = React.useState(opening?.interval ?? data.plan?.interval ?? 'year');
  // Admin A3: a discount code pre-validated for the plans on offer (CheckoutPromo).
  const [promo, setPromo] = React.useState(null);
  const buyable = data.tiers
    .filter((t) => tierAction(t, data.payment, data.plan, billingInterval, data.early_access === true).kind === 'buy')
    .map((t) => t.key);
  const steps = data.tiers.find((t) => t.steps?.length)?.steps ?? [];
  const [stepIdx, setStepIdx] = React.useState(opening?.stepIdx ?? stepIndex(steps, data.plan?.plan_visits ?? null));
  const step = steps[stepIdx] ?? null;
  const atStep = (t) => (t.steps?.length && step ? { visits: step.visits } : {});
  // CVL-588 S7: the top step on monthly billing asks for a monthly limit, pre-filled (the payload's auto_scale).
  const ask = limitAsk(data.auto_scale, step?.visits ?? null, billingInterval);
  const askFor = (t) => (t.steps?.length ? ask : null);
  const [limit, setLimit] = React.useState(String(limitPrefill(data.auto_scale) ?? ''));
  // The press waiting on the rail, and the cheaper tier waiting on the dialog.
  const [selected, setSelected] = React.useState(opening?.selected ?? null);
  const [downgrading, setDowngrading] = React.useState(null);

  const schedule = async (t, reasons, note) => {
    setBusy('downgrade');
    setRefusal(null);
    const res = await connectCall('/connect/billing/downgrade', {
      method: 'POST',
      body: { ws, plan: t.key, ...atStep(t), ...limitBody(askFor(t), limit), reasons, note },
    });
    setBusy('');
    if (res.status === 200) {
      setDowngrading(null);
      onScheduled(res.body.pending);
      return;
    }
    setDowngrading(null);
    setRefusal(downgradeRefusal(res.body));
  };

  const change = async (t) => {
    setBusy(t.key);
    setRefusal(null);
    const res = await connectCall('/connect/billing/change', {
      method: 'POST',
      body: { ws, ...planPurchase(t.key, billingInterval), ...atStep(t), ...limitBody(askFor(t), limit) },
    });
    setBusy('');
    if (res.status === 200) {
      onChanged(res.body.plan, res.body.interval);
      return;
    }
    setRefusal(changeRefusal(res.body));
  };

  const shown = data.tiers.map((t) => tierAtStep(t, step));

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1.5 }}>
          <Typography variant="subtitle2">Plans</Typography>
          <Switch
            size="small"
            checked={billingInterval === 'year'}
            onChange={(e) => setBillingInterval(e.target.checked ? 'year' : 'month')}
            slotProps={{ input: { 'aria-label': 'Billed yearly' } }}
          />
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            Billed yearly · 2 months free
          </Typography>
        </Stack>
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: 'repeat(3, minmax(0, 1fr))' } }}>
          {shown.map((t, i) => {
            const base = tierAction(t, data.payment, data.plan, billingInterval, data.early_access === true);
            const stepAct = data.early_access === true ? null : scaleStepAction(t, data.plan, step?.visits, data.payment);
            const action = stepAct ?? base;
            const pressable = PRESSABLE.includes(action.kind);
            const previous = i > 0 && !t.legacy ? shown[i - 1] : null;
            const plus = previous ? everythingPlus(t, previous) : [];
            // The Scale card is "current" only at the step on file; moved off it, the chip goes.
            const onFile = t.current && (!t.steps?.length || !step || step.visits === (data.plan?.plan_visits ?? steps[0]?.visits));
            return (
              <Card
                key={t.key}
                variant="outlined"
                sx={{ borderColor: t.current ? SEVERITIES.win.ink : undefined, display: 'flex', flexDirection: 'column' }}
              >
                <CardContent sx={{ display: 'flex', flexDirection: 'column', flexGrow: 1 }}>
                  <Stack direction="row" spacing={0.75} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                    <Typography variant="subtitle1">{t.name}</Typography>
                    {onFile && (
                      <Chip size="small" label="Current plan" sx={{ bgcolor: SEVERITIES.win.wash, color: SEVERITIES.win.ink }} />
                    )}
                    {t.recommended && !t.current && <Chip size="small" label="Fits your usage" />}
                    {t.legacy && <Chip size="small" label="Early access" />}
                  </Stack>
                  <Typography variant="h6" sx={{ mt: 0.5 }}>
                    {promo?.totals?.[t.key] ? (
                      <>
                        <s>{tierPriceLine(t, billingInterval)}</s> {dollars(promo.totals[t.key].total_cents)}
                      </>
                    ) : tierPriceLine(t, billingInterval)}
                  </Typography>
                  {t.steps?.length > 0 && step && (
                    <Box sx={{ px: 1, mt: 1 }}>
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>{num(step.visits)} visits a month</Typography>
                      <Slider
                        size="small"
                        value={stepIdx}
                        min={0}
                        max={steps.length - 1}
                        step={1}
                        marks={sliderMarks(steps)}
                        valueLabelDisplay="auto"
                        valueLabelFormat={(v) => shortCount(steps[v]?.visits ?? 0)}
                        getAriaValueText={(v) => `${num(steps[v]?.visits ?? 0)} visits a month`}
                        aria-label={`${t.name} visits a month`}
                        disabled={busy !== ''}
                        onChange={(e, v) => setStepIdx(Array.isArray(v) ? v[0] : v)}
                      />
                      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{stepNote(steps, stepIdx)}</Typography>
                      {stepIdx === steps.length - 1 && (
                        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{aboveTopLine(steps)}</Typography>
                      )}
                      {askFor(t) && pressable && <MonthlyLimitField value={limit} help={ask.help} onChange={setLimit} disabled={busy !== ''} />}
                    </Box>
                  )}
                  <Stack spacing={0.25} sx={{ mt: 1 }}>
                    {allowanceLines(t).map((line) => (
                      <Typography key={line} variant="body2">{line}</Typography>
                    ))}
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>{t.replay_note}</Typography>
                    {/* What is kept, as the server states it today (spec §1 "Data kept"). */}
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {historyLine(t.event_retention_months)} · {replayLine(t.replay_retention_days)}
                    </Typography>
                  </Stack>
                  {plus.length > 0 && (
                    <Box sx={{ mt: 1 }}>
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>Everything in {previous.name}, plus:</Typography>
                      <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                        {plus.map((line) => (
                          <Typography key={line} component="li" variant="caption">{line}</Typography>
                        ))}
                      </Box>
                    </Box>
                  )}
                  <Box sx={{ flexGrow: 1 }} />
                  <Box sx={{ mt: 1.5 }}>
                    {pressable ? (
                      <Button
                        size="small"
                        variant={action.kind === 'buy' ? 'contained' : 'outlined'}
                        color={action.kind === 'downgrade' ? 'inherit' : 'primary'}
                        disabled={busy !== ''}
                        onClick={() => (action.kind === 'downgrade' ? setDowngrading(t) : setSelected({ tier: t, action: action.kind }))}
                      >
                        {busy === t.key ? (action.kind === 'buy' ? 'Opening…' : 'Changing…') : action.label}
                      </Button>
                    ) : (
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>{action.why}</Typography>
                    )}
                  </Box>
                </CardContent>
              </Card>
            );
          })}
        </Box>
        <CheckoutPromo ws={ws} plans={buyable} interval={billingInterval} onChange={setPromo} />
        {selected && (
          <ChangeSummary
            summary={changeSummary({ from: data.plan, to: selected.tier, interval: billingInterval, action: selected.action, promo: promo?.totals?.[selected.tier.key] ?? null })}
            busy={busy}
            onBack={() => setSelected(null)}
            onConfirm={() => {
              const { tier: t, action } = selected;
              setSelected(null);
              if (action === 'buy') buy({ ...planPurchase(t.key, billingInterval), ...atStep(t), ...limitBody(askFor(t), limit), ...(promo ? { promo: promo.code } : {}) }, t.key);
              else change(t);
            }}
          />
        )}
        <DowngradeDialog
          open={downgrading !== null}
          from={data.plan}
          to={downgrading}
          busy={busy}
          onKeep={() => setDowngrading(null)}
          onConfirm={(reasons, note) => schedule(downgrading, reasons, note)}
        />
        {data.early_access === true && (
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1.5 }}>{EARLY_ACCESS_LINE}</Typography>
        )}
      </CardContent>
    </Card>
  );
}

BillingTiers.propTypes = {
  busy: PropTypes.string.isRequired,
  buy: PropTypes.func.isRequired,
  data: PropTypes.object.isRequired,
  onChanged: PropTypes.func.isRequired,
  onScheduled: PropTypes.func.isRequired,
  setBusy: PropTypes.func.isRequired,
  setRefusal: PropTypes.func.isRequired,
  ws: PropTypes.string,
};
