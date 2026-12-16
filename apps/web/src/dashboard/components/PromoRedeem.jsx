import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../internals/severity';
import { connectCall } from '../internals/connect-call';
import {
  appliedLine, canApply, fmtDate, offerLine, overrideChip, promotionLine, refusalLine,
} from '../internals/promo-logic';

// BILLING → "Redeem code" and the Promotions list (admin A3; Uber's redeem
// field: Apply disabled until typed, the refusal inline under the field, a
// success banner, then the list). One validator on the server; every figure
// here is the server's.

/** The plan card's chip for a trial ("N days left") or a comp. */
export function OverrideChip({ override }) {
  const chip = overrideChip(override);
  if (!chip) return null;
  const sev = SEVERITIES[chip.severity];
  return <Chip size="small" label={chip.label} sx={{ bgcolor: sev.wash, color: sev.ink }} />;
}
OverrideChip.propTypes = { override: PropTypes.object };

export default function PromoRedeem({ ws, onApplied }) {
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(null);
  const [done, setDone] = React.useState(null);
  const [list, setList] = React.useState(null);

  const loadList = React.useCallback(async () => {
    const res = await connectCall(`/connect/billing/promos?ws=${ws}`);
    if (res.status === 200) setList(res.body.promotions ?? []);
  }, [ws]);
  React.useEffect(() => {
    setCode('');
    setError(null);
    setDone(null);
    loadList();
  }, [ws, loadList]);

  const apply = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    const res = await connectCall('/connect/billing/promo', { method: 'POST', body: { ws, code: code.trim(), apply: true } });
    setBusy(false);
    if (res.status === 200) {
      setDone(appliedLine(res.body.offer, res.body.trial_ends_at));
      setCode('');
      loadList();
      onApplied?.();
      return;
    }
    // A discount code is valid but belongs at checkout: say what it gives.
    if (res.body?.error === 'discount_at_checkout') {
      const check = await connectCall('/connect/billing/promo', { method: 'POST', body: { ws, code: code.trim() } });
      setError(`${offerLine(check.body?.offer) ?? ''} ${refusalLine('discount_at_checkout')}`.trim());
      return;
    }
    setError(refusalLine(res.status === 0 ? 'unavailable' : res.body?.error));
  };

  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>Redeem code</Typography>
        <Stack sx={{ alignItems: 'flex-start' }} component="form" direction="row" spacing={1} onSubmit={apply}>
          <TextField
            size="small"
            label="Promotion code"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setError(null);
            }}
            error={Boolean(error)}
            helperText={error ?? ' '}
            slotProps={{ htmlInput: { autoCapitalize: 'characters', spellCheck: false } }}
            sx={{ minWidth: 260 }}
          />
          <Button type="submit" variant="outlined" disabled={!canApply(code, busy)}>
            {busy ? 'Applying…' : 'Apply'}
          </Button>
        </Stack>
        {done && (
          <Typography variant="body2" sx={{ color: SEVERITIES.win.ink, mt: 0.5 }} role="status">
            {done}
          </Typography>
        )}
        {list && list.length > 0 && (
          <>
            <Typography variant="subtitle2" sx={{ mt: 2, mb: 0.5 }}>Promotions</Typography>
            <Stack spacing={0.5}>
              {list.map((p) => (
                <Stack sx={{ alignItems: 'baseline' }} key={`${p.code}-${p.redeemed_at ?? 'pending'}`} direction="row" spacing={1}>
                  <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{p.code}</Typography>
                  <Typography variant="body2">{promotionLine(p)}</Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                    {p.redeemed_at ? `redeemed ${fmtDate(p.redeemed_at)}` : ''}
                  </Typography>
                </Stack>
              ))}
            </Stack>
          </>
        )}
      </CardContent>
    </Card>
  );
}

PromoRedeem.propTypes = {
  onApplied: PropTypes.func,
  ws: PropTypes.string,
};
