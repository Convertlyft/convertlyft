import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../internals/severity';
import { connectCall } from '../internals/connect-call';
import { canApply, discountAppliedLine, refusalLine } from '../internals/promo-logic';

// CHECKOUT'S PROMOTION CODE (admin A3, R6 A): a collapsed "Add promotion code"
// (Framer) that pre-validates the code against each plan on offer through the
// one validator and shows the server's new total (Hotjar). The code then rides
// the checkout request; the server reserves it and attaches its own coupon.
// Stripe's own promo box is never shown.

export default function CheckoutPromo({ ws, plans, interval, onChange }) {
  const [open, setOpen] = React.useState(false);
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(null);
  const [applied, setApplied] = React.useState(null);

  const check = React.useCallback(async (value) => {
    setBusy(true);
    setError(null);
    const totals = {};
    let offer = null;
    for (const plan of plans) {
      // One answer per plan: the total is the server's, never computed here.
      const res = await connectCall('/connect/billing/promo', { method: 'POST', body: { ws, code: value, plan, interval } }); // eslint-disable-line no-await-in-loop
      if (res.status !== 200) {
        setBusy(false);
        setApplied(null);
        onChange(null);
        setError(refusalLine(res.status === 0 ? 'unavailable' : res.body?.error));
        return;
      }
      offer = res.body.offer;
      totals[plan] = { price_cents: res.body.price_cents, total_cents: res.body.total_cents };
    }
    setBusy(false);
    const next = { code: value, offer, totals };
    setApplied(next);
    onChange(next);
  }, [ws, plans, interval, onChange]);

  // A different interval prices differently: ask again.
  React.useEffect(() => {
    if (applied) check(applied.code);
  }, [interval]); // eslint-disable-line react-hooks/exhaustive-deps

  if (plans.length === 0) return null;
  if (!open) {
    return (
      <Button size="small" onClick={() => setOpen(true)} sx={{ mt: 1 }}>Add promotion code</Button>
    );
  }
  if (applied) {
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 1 }}>
        <Typography variant="body2" sx={{ color: SEVERITIES.win.ink }}>
          {applied.code}: {discountAppliedLine(applied.offer, null)} New totals are shown beside each plan.
        </Typography>
        <Button size="small" color="error" onClick={() => { setApplied(null); onChange(null); }}>Remove</Button>
      </Stack>
    );
  }
  return (
    <Stack component="form" direction="row" spacing={1} sx={{ alignItems: 'flex-start', mt: 1 }}
      onSubmit={(e) => { e.preventDefault(); check(code.trim()); }}>
      <TextField size="small" label="Promotion code" value={code} error={Boolean(error)} helperText={error ?? ' '}
        onChange={(e) => { setCode(e.target.value); setError(null); }} />
      <Button type="submit" variant="outlined" disabled={!canApply(code, busy)}>{busy ? 'Checking…' : 'Apply'}</Button>
    </Stack>
  );
}

CheckoutPromo.propTypes = {
  interval: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  plans: PropTypes.arrayOf(PropTypes.string).isRequired,
  ws: PropTypes.string,
};
