import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { roomAction, sayRefusal } from './api';
import { ActionButton } from './action';
import { guessCountry, MARKET_COUNTRIES } from '../market-guess';
import { SEO_ROOM as W } from '../../../../../../packages/db/src/owner-words';

/**
 * S4 (owner rulings 2026-10-15 Q4/Q5): the keywords step waits for the owner to confirm the
 * country. One question, one press, right where the waiting step shows — never a failure, never
 * the wizard. Confirming stores the market (phones; changeable in Rank tracking) and runs the chain
 * again from keywords.
 */
export async function confirmCountry(ws, site, code) {
  const domain = String(site ?? '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  const base = { location_code: code, language_code: 'en', device: 'mobile' };
  const t = await roomAction('set-rank-targets', ws, { ...base, domain, keywords: [], depth: 100 });
  if (!t.ok) return t;
  // CVL-482 3.6: the primary market's answer is read too (inventory: it was unchecked).
  const p = await roomAction('set-primary-market', ws, base);
  if (!p.ok) return p;
  return roomAction('run-flow', ws, { fromStep: 'enrich' });
}

export default function ConfirmCountry({ ws, site, onDone }) {
  const guess = guessCountry(site);
  const [changing, setChanging] = React.useState(!guess);
  const [code, setCode] = React.useState(guess?.code ?? '');
  const [busy, setBusy] = React.useState(false);
  // CVL-482 3.6 (owner Q8): Short presses; a refusal is the room's banner with its reason.
  const confirm = async (c) => {
    setBusy(true);
    const r = await confirmCountry(ws, site, Number(c));
    setBusy(false);
    if (!r.ok) return sayRefusal('store the country', r);
    onDone?.();
    return true;
  };
  const label = MARKET_COUNTRIES.find((x) => x.code === Number(code))?.label;
  return (
    <Card variant="outlined" sx={{ p: 2, mb: 2, borderColor: 'warning.main' }} aria-label={W.waitingForYou}>
      <Stack sx={{ alignItems: { sm: 'center' } }} direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
        <Typography variant="body2" sx={{ flexGrow: 1, minWidth: 0 }}>
          {changing ? W.pickCountry : `${W.oneQuestion} ${guess?.label}?`}
        </Typography>
        {changing ? (
          <Stack sx={{ alignItems: 'center' }} direction="row" spacing={1}>
            <TextField select size="small" label={W.customersIn} value={code} onChange={(e) => setCode(e.target.value)} sx={{ minWidth: 220 }}>
              {MARKET_COUNTRIES.map((c) => <MenuItem key={c.code} value={c.code}>{c.label}</MenuItem>)}
            </TextField>
            <ActionButton kind="short" variant="contained" size="medium" disabled={!code} label={label ? `${W.yes}, ${label}` : W.yes} run={() => confirm(code)} />
          </Stack>
        ) : (
          <Stack direction="row" spacing={1}>
            <ActionButton kind="short" variant="contained" size="medium" label={`${W.yes}, ${guess.label}`} run={() => confirm(guess.code)} />
            <Button disabled={busy} onClick={() => setChanging(true)}>{W.change}</Button>
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
ConfirmCountry.propTypes = { ws: PropTypes.string.isRequired, site: PropTypes.string, onDone: PropTypes.func, toast: PropTypes.func };
