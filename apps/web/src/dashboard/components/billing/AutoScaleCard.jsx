import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { EXTRA_VISITS, PRICING } from '../../../../../../packages/db/src/owner-words';
import { limitHelpLine, limitShownLine } from '../../internals/plans-logic';
import MonthlyLimitField from './MonthlyLimitField';

/**
 * Pricing v2 V5: auto-scale, off unless the owner sets a monthly limit. It only ever moves UP, to the
 * step that fits this month's visits, never above the limit, and emails first (billing-auto-scale.ts).
 * Moving down is always the owner's press. Monthly Pro only (the payload's `allowed`).
 *
 * CVL-588 S7 (GLOSSARY D34): on the top step, monthly, the limit is required (`limit_required`, extra_visits on):
 * no Off switch, the limit as "Monthly limit: $X a month", Change limit, and the extra-visits line under it.
 */
export const AUTO_SCALE_OFF = 'Off. Your price stays the same.';
export const AUTO_SCALE_ON = (cap) => `On. When your visits pass your step, we move you to the step that fits, up to $${cap} a month, and email you a day before.`;
export const AUTO_SCALE_DOWN = `Your traffic dropped? ${PRICING.moveDown} any time, above.`;

export default function AutoScaleCard({ ws, autoScale }) {
  const [cap, setCap] = React.useState(autoScale?.monthly_cap_usd ?? null);
  // A required limit not set yet starts from the payload's default, as the plan picker does.
  const [draft, setDraft] = React.useState(autoScale?.limit_required && autoScale.monthly_cap_usd == null && autoScale.default_usd != null ? String(autoScale.default_usd) : '');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(null);
  if (!autoScale) return null;

  const save = async (value) => {
    setBusy(true);
    setError(null);
    const res = await connectCall('/connect/billing/auto-scale', { method: 'POST', body: { ws, monthly_cap_usd: value } });
    setBusy(false);
    if (res.status === 200) { setCap(res.body.monthly_cap_usd); setDraft(''); return; }
    setError(res.body?.reason ?? 'The limit could not be saved. Nothing was changed.');
  };
  const typed = Number(draft);

  return (
    <Card variant="outlined" id="auto-scale">
      <CardContent>
        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>{PRICING.autoScale}</Typography>
        {!autoScale.allowed ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{PRICING.autoScale} works on monthly billing only.</Typography>
        ) : autoScale.limit_required ? (
          <>
            <Typography variant="body2">{cap != null ? limitShownLine(cap) : EXTRA_VISITS.limitEmailNothing}</Typography>
            <MonthlyLimitField value={draft} help={limitHelpLine(autoScale)} onChange={setDraft} disabled={busy} />
            <Button size="small" variant="outlined" sx={{ mt: 1 }} disabled={busy || !(typed > 0)} onClick={() => save(typed)}>{EXTRA_VISITS.changeLimit}</Button>
          </>
        ) : (
          <>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <Switch
                checked={cap != null}
                disabled={busy || (cap == null && !(typed > 0))}
                onChange={(e) => save(e.target.checked ? typed : null)}
                slotProps={{ input: { 'aria-label': PRICING.autoScale } }}
              />
              <Typography variant="body2">{cap != null ? AUTO_SCALE_ON(cap) : AUTO_SCALE_OFF}</Typography>
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 1 }}>
              <TextField
                size="small"
                label="Monthly limit ($)"
                value={draft}
                onChange={(e) => setDraft(e.target.value.replace(/[^0-9.]/g, ''))}
                slotProps={{ htmlInput: { inputMode: 'decimal', maxLength: 8 } }}
              />
              <Button size="small" variant="outlined" disabled={busy || !(typed > 0)} onClick={() => save(typed)}>Set limit</Button>
            </Stack>
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>{AUTO_SCALE_DOWN}</Typography>
          </>
        )}
        {error && <Typography variant="body2" sx={{ mt: 1 }}>{error}</Typography>}
      </CardContent>
    </Card>
  );
}

AutoScaleCard.propTypes = { ws: PropTypes.string.isRequired, autoScale: PropTypes.object };
