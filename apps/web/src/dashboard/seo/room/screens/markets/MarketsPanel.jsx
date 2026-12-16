import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import { Pill } from '../../kit';
import { fmtNum } from '../../format';
import { roomAction, sayRefusal } from '../../api';
import { ActionButton } from '../../action';
import ConfirmDialog from '../../ConfirmDialog';
import { ADD_KEYWORDS_LINE, fmtCheckTime, marketKey, marketLabel } from '../../markets';
import { LOCATIONS, getLanguageCode, getLanguageOptions } from '../../../locations';

const COUNTRIES = LOCATIONS.filter((l) => !l.adsOnly);
const body = (m) => ({ location_code: m.locationCode, language_code: m.languageCode, device: m.device });

/**
 * App touch-ups #8 — Settings → Markets. Every market the site tracks, with
 * Make primary and Remove behind a confirm, and "+ Add market": country,
 * language and device, with what the checks use of the plan shown before the press.
 * Adding never changes which market is primary.
 */
export default function MarketsPanel({ ws, room, toast, refresh }) {
  const markets = room.markets ?? [];
  const [adding, setAdding] = React.useState(false);
  const [confirm, setConfirm] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const run = async () => {
    setBusy(true);
    const { kind, m } = confirm;
    const r = await roomAction(kind === 'primary' ? 'set-primary-market' : 'remove-rank-market', ws, body(m));
    setBusy(false);
    setConfirm(null);
    const status = r.body?.status;
    // CVL-482 3.6 (owner Q8): a refusal is the room's banner with the server's own reason, never a toast that goes.
    if (!r.ok || status !== (kind === 'primary' ? 'set' : 'removed')) {
      return sayRefusal(`${kind === 'primary' ? 'make primary' : 'remove'} ${marketLabel(m)}`, { ...r, reason: r.reason ?? r.body?.reason ?? 'That did not work.' });
    }
    toast(kind === 'primary' ? `${marketLabel(m)} is now your primary market.` : `Stopped checks for ${marketLabel(m)}. Past checks stay readable.`);
    refresh();
    return true;
  };
  // Inventory #15: a site's only market is never offered Remove (it holds every tracked search), primary or not.
  const only = markets.length === 1;
  return (
    <Box>
      <Stack direction="row" sx={{ mb: 1, alignItems: 'center' }}>
        <Typography variant="body2" sx={{ flexGrow: 1 }}>Markets</Typography>
        {markets.length ? <Button size="small" variant="contained" onClick={() => setAdding(true)} sx={{ minHeight: 44 }}>+ Add market</Button> : null}
      </Stack>
      {markets.length === 0 ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>No market yet. Set one in SEO setup.</Typography> : (
        <Stack spacing={1}>
          {markets.map((m) => (
            <Stack key={marketKey(m)} direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
              <Typography variant="body2" sx={{ flexGrow: 1 }}>{marketLabel(m)}</Typography>
              {m.primary ? <Pill tone="info">Primary</Pill> : (
                <Stack direction="row" spacing={1}>
                  <Button size="small" onClick={() => setConfirm({ kind: 'primary', m })} sx={{ minHeight: 44 }}>Make primary</Button>
                  {only ? null : <Button size="small" color="error" onClick={() => setConfirm({ kind: 'remove', m })} sx={{ minHeight: 44 }}>Remove</Button>}
                </Stack>
              )}
            </Stack>
          ))}
        </Stack>
      )}
      <ConfirmDialog
        open={Boolean(confirm)}
        busy={busy}
        title={confirm?.kind === 'primary' ? `Make ${marketLabel(confirm?.m)} primary?` : `Remove ${marketLabel(confirm?.m)}?`}
        text={confirm?.kind === 'primary' ? `Research and AI visibility will use ${marketLabel(confirm?.m)} from now on.` : `Stops checks for ${marketLabel(confirm?.m)}. Past checks stay readable.`}
        confirmLabel={confirm?.kind === 'primary' ? 'Make primary' : 'Remove'}
        onConfirm={run}
        onClose={() => setConfirm(null)}
      />
      {adding ? <AddMarketDialog ws={ws} markets={markets} onClose={() => setAdding(false)} toast={toast} refresh={refresh} /> : null}
    </Box>
  );
}
MarketsPanel.propTypes = { ws: PropTypes.string.isRequired, room: PropTypes.object.isRequired, toast: PropTypes.func.isRequired, refresh: PropTypes.func.isRequired };

/** The line under the form, before the press: rank checks are part of the plan's keywords tracked (CVL-448: no credit price). */
export function costLine(quote) {
  if (!quote) return null;
  const k = quote.keywords;
  return `Rank checks for ${fmtNum(k)} keyword${k === 1 ? '' : 's'} are included in your plan.`;
}

export function AddMarketDialog({ ws, markets, onClose, toast, refresh }) {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'));
  const [country, setCountry] = React.useState(2840);
  const [language, setLanguage] = React.useState(getLanguageCode(2840));
  const [device, setDevice] = React.useState('desktop');
  const [quote, setQuote] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [quoteError, setQuoteError] = React.useState(null);
  const [saving, setSaving] = React.useState(false);
  const m = { locationCode: country, languageCode: language, device };
  const key = marketKey(m);
  const label = marketLabel(m);
  const duplicate = markets.some((x) => marketKey(x) === key);
  React.useEffect(() => {
    setQuote(null);
    setError(null);
    setQuoteError(null);
    if (duplicate) return undefined;
    let live = true;
    roomAction('add-market', ws, { market: key, preview: true }).then((r) => {
      if (!live) return;
      if (r.ok && r.body?.status === 'quote') setQuote(r.body); else setQuoteError(r.reason ?? r.body?.reason ?? 'that did not work');
    });
    return () => { live = false; };
  }, [ws, key, duplicate]);
  const add = async () => {
    setSaving(true);
    const r = await roomAction('add-market', ws, { market: key });
    setSaving(false);
    if (!r.ok || r.body?.status !== 'added') { setError(r.reason ?? r.body?.reason ?? 'that did not work'); return false; }
    toast(r.body.firstCheckAt ? `Added ${label}. First rank check ${fmtCheckTime(r.body.firstCheckAt)}.` : `Added ${label}. ${ADD_KEYWORDS_LINE}`);
    refresh();
    onClose();
    return true;
  };
  const waiting = !duplicate && !quote && !quoteError;
  return (
    <Dialog open onClose={saving ? undefined : onClose} fullScreen={phone} fullWidth maxWidth="sm" aria-labelledby="add-market-title">
      <DialogTitle id="add-market-title">Add market</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField select size="small" label="Country" value={country} sx={{ minWidth: 220 }}
              onChange={(e) => { const c = Number(e.target.value); setCountry(c); setLanguage(getLanguageCode(c)); }}>
              {COUNTRIES.map((l) => <MenuItem key={l.code} value={l.code} sx={{ '&&': { minHeight: { xs: 44, sm: 36 } } }}>{l.label}</MenuItem>)}
            </TextField>
            <TextField select size="small" label="Language" value={language} onChange={(e) => setLanguage(e.target.value)} sx={{ minWidth: 160 }}>
              {getLanguageOptions(country).map((o) => <MenuItem key={o.code} value={o.code} sx={{ '&&': { minHeight: { xs: 44, sm: 36 } } }}>{o.label}</MenuItem>)}
            </TextField>
          </Stack>
          <RadioGroup row value={device} onChange={(e) => setDevice(e.target.value)} aria-label="Device">
            <FormControlLabel value="desktop" control={<Radio />} label="Desktop" />
            <FormControlLabel value="mobile" control={<Radio />} label="Mobile" />
          </RadioGroup>
          {duplicate ? <Typography variant="body2">You already track {label}.</Typography> : null}
          {quote ? <Typography variant="body2">{costLine(quote)}</Typography> : null}
          {quote?.overLimit ? <Typography variant="body2" sx={{ color: 'warning.main' }}>{quote.reason}</Typography> : null}
          {quoteError ? <Typography variant="body2" sx={{ color: 'error.main' }}>Couldn&apos;t work out the cost for {label}: {quoteError}</Typography> : null}
          {error ? <Typography variant="body2" sx={{ color: 'error.main' }}>Couldn&apos;t add {label}: {error}</Typography> : null}
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            The new market tracks the same keywords as your primary market, checked weekly. Your primary market does not change.
          </Typography>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose} disabled={saving} sx={{ minHeight: 44 }}>Cancel</Button>
        {/* CVL-482 3.6 (owner Q8): Short — pressed at once, "Adding…" and locked; the cost line above is said before the press. */}
        <ActionButton kind="short" variant="contained" size="medium" label={waiting ? 'Working out the cost…' : 'Add market'} busyLabel="Adding…"
          disabled={saving || waiting || duplicate || !quote || quote.overLimit} run={add} />
      </DialogActions>
    </Dialog>
  );
}
AddMarketDialog.propTypes = {
  ws: PropTypes.string.isRequired, markets: PropTypes.array.isRequired, onClose: PropTypes.func.isRequired, toast: PropTypes.func.isRequired, refresh: PropTypes.func.isRequired,
};
