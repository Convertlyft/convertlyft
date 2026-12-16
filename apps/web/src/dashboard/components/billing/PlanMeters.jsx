import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { historyLine, replayLine } from '../../internals/billing-logic';
import { meterLine, meterWarns } from '../../internals/usage-logic';
import { EXTRA_VISITS, PRICING } from '../../../../../../packages/db/src/owner-words';
import {
  LEGACY_PLAN_LINE,
  allowanceLines,
  allowanceRows,
  countedLine,
  currentPlanLine,
  extraVisitsMeter,
  fitsLine,
  keepPlanLabel,
  renewalLine,
} from '../../internals/plans-logic';

// THE TOP OF PLANS & BILLING (pricing spec §5.1): the plan on file, the three
// meters for the month with the named allowances, and "fits your usage".
// CVL-448 (a): credits are a hidden cost meter, never shown here. Every figure
// is the payload's (`/connect/billing`); the sentences are plans-logic.js's.

const METER_KINDS = ['visits', 'pages', 'replays'];
const NO_ACCOUNT_LINE = 'Usage is counted per billing account, and this site has none yet.';

export default function PlanMeters({ data, headline, busy, canPortal, onPortal, onKeep, overrideChip = null }) {
  const plan = data?.plan ?? null;
  const renewal = renewalLine(plan);
  const keepLabel = keepPlanLabel(plan);
  // The month's named allowances (none on file: no rows).
  const allowances = allowanceRows(data?.allowances ?? null);
  const meters = data?.meters ?? null;
  const lines = meters
    ? METER_KINDS.map((kind) => ({ kind, line: meterLine(kind, meters[kind]), warn: meterWarns(meters[kind]) })).filter((m) => m.line)
    : [];
  const fit = fitsLine(data?.fits ?? null, data?.tiers ?? []);
  const extra = extraVisitsMeter(data); // CVL-592: the top step's extra visits and limit (only with extra_visits on)

  return (
    <Stack spacing={2}>
      {/* ---------------- the plan on file ---------------- */}
      <Card variant="outlined">
        <CardContent>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>Your plan</Typography>
          {headline && (
            <Typography variant="body2" sx={{ color: 'text.secondary', mb: plan ? 1 : 0 }}>{headline}</Typography>
          )}
          {plan && (
            <>
              <Typography variant="h6">{currentPlanLine(plan)} {overrideChip}</Typography>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mt: 1 }}>
                {allowanceLines(plan).map((line) => (
                  <Chip key={line} size="small" label={line} />
                ))}
              </Stack>
              <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
                {PRICING.refills}
              </Typography>
              {/* What is kept, as the server states it today (spec §1 "Data kept"). */}
              <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                {historyLine(plan.event_retention_months)} · {replayLine(plan.replay_retention_days)}
              </Typography>
              {plan.legacy && (
                <Typography variant="body2" sx={{ mt: 1 }}>{LEGACY_PLAN_LINE}</Typography>
              )}
              {/* Spec §5.1 "renews on"; §5.6 what is kept until when. Stripe's own date, off the payload. */}
              {renewal && <Typography variant="body2" sx={{ mt: 1 }}>{renewal}</Typography>}
            </>
          )}
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mt: 1.5 }}>
            {keepLabel && canPortal && (
              <Button size="small" variant="contained" disabled={busy !== ''} onClick={onKeep}>
                {busy === 'keep' ? 'Keeping…' : keepLabel}
              </Button>
            )}
            {canPortal && (
              <Button size="small" variant="outlined" disabled={busy !== ''} onClick={onPortal}>
                {busy === 'portal' ? 'Opening…' : 'Manage on Stripe — invoices and card'}
              </Button>
            )}
          </Stack>
        </CardContent>
      </Card>

      {/* ---------------- the meters and the allowances ---------------- */}
      <Card variant="outlined">
        <CardContent>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            Usage this month{meters?.month ? ` (${String(meters.month).slice(0, 7)})` : ''}
          </Typography>
          {meters ? (
            <Stack spacing={0.75}>
              {lines.map((m) => (
                <Typography key={m.kind} variant="body2" sx={m.warn ? { color: SEVERITIES.warn.ink } : undefined}>
                  {m.line}
                </Typography>
              ))}
              {extra?.lines.map((line) => <Typography key={line} variant="body2">{line}</Typography>)}
              {extra?.changeLimit && (
                <Button size="small" variant="text" sx={{ alignSelf: 'flex-start' }}
                  onClick={() => document.getElementById('auto-scale')?.scrollIntoView({ behavior: 'smooth' })}>
                  {EXTRA_VISITS.changeLimit}
                </Button>
              )}
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                {`Visits and ${PRICING.pagesScanned.toLowerCase()} reset on the first of each month.`}
                {meters.enforced === false ? ' Counted and shown; nothing is limited while paid plans are not open.' : ''}
              </Typography>
            </Stack>
          ) : (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{NO_ACCOUNT_LINE}</Typography>
          )}
          {allowances.length > 0 && (
            <Table size="small" sx={{ mt: 1.5 }} aria-label={PRICING.refills}>
              <TableBody>
                {allowances.map((r) => (
                  <TableRow key={r.kind}>
                    <TableCell>
                      {r.label}
                      {r.note ? <Typography variant="caption" component="div" sx={{ color: 'text.secondary' }}>{r.note}</Typography> : null}
                    </TableCell>
                    <TableCell align="right" sx={r.full ? { color: SEVERITIES.warn.ink } : undefined}>{r.line}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* ---------------- fits your usage ---------------- */}
      {fit && (
        <Card variant="outlined">
          <CardContent>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>Fits your usage</Typography>
            <Typography variant="body2">{fit}</Typography>
            {countedLine(data?.fits) && (
              <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>{countedLine(data?.fits)}</Typography>
            )}
          </CardContent>
        </Card>
      )}
    </Stack>
  );
}

PlanMeters.propTypes = {
  busy: PropTypes.string.isRequired,
  canPortal: PropTypes.bool,
  data: PropTypes.object,
  headline: PropTypes.string,
  onKeep: PropTypes.func,
  onPortal: PropTypes.func.isRequired,
  overrideChip: PropTypes.node,
};
