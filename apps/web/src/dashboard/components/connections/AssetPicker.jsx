import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Skeleton from '@mui/material/Skeleton';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { connectCall } from '../../internals/connect-call';
import { forgetProviderReads } from '../../internals/useConnectRead';
import { serviceFailure } from '../../internals/channels-logic';
import { COPY, PROVIDERS, pickerCaption, pickerEmpty, refusalLine } from '../../internals/connectionsPage';

/**
 * The picker: a dialog with a search field over what the linked account lists,
 * a radio list and Save. Assets are listed ONLY here, when the person opens it —
 * never on a poll (listing can flip a row to "Reconnect needed" when Google has
 * stopped accepting our access, which is the point of asking, not of polling).
 * The caption says how many were listed and never that this is all of them.
 */

const SHOWN = 200;

export default function AssetPicker({ provider, ws, site, current, onClose, onSaved, onChanged, onDown }) {
  const P = provider ? PROVIDERS[provider] : null;
  const [list, setList] = React.useState(null); // null = listing
  const [line, setLine] = React.useState(null); // { tone, text }
  const [query, setQuery] = React.useState('');
  const [choice, setChoice] = React.useState(current ?? '');
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!provider) return undefined;
    let cancelled = false;
    setList(null);
    setLine(null);
    setQuery('');
    setChoice(current ?? '');
    connectCall(`/connect/${provider}/asset?ws=${ws}`).then((res) => {
      if (cancelled) return;
      const fail = serviceFailure(res.status, res.body);
      if (!fail) return setList(Array.isArray(res.body?.choices) ? res.body.choices : []);
      setList([]);
      if (fail === 'service_down') return onDown();
      // Google stopped accepting the link: the row now says so — close and let it.
      if (fail === 'needs_reauth') return onChanged();
      setLine(fail === 'grant_pending' ? { tone: 'warn', text: COPY.grantPending } : refusalLine(fail, site));
      return undefined;
    });
    return () => {
      cancelled = true;
    };
  }, [provider, ws]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setSaving(true);
    const res = await connectCall(`/connect/${provider}/asset`, { method: 'POST', body: { ws, asset_ref: choice } });
    setSaving(false);
    const fail = serviceFailure(res.status, res.body);
    if (!fail) {
      // L11: the next visit to a page that shows this provider's data reads it again.
      forgetProviderReads(provider);
      return onSaved(res.body);
    }
    if (fail === 'service_down') return onDown();
    if (fail === 'needs_reauth') return onChanged();
    setLine(refusalLine(fail, site));
    return undefined;
  };

  const q = query.trim().toLowerCase();
  const matches = (list ?? []).filter((c) => !q || String(c.label ?? c.id).toLowerCase().includes(q));
  return (
    <Dialog
      open={Boolean(provider)}
      onClose={saving ? undefined : onClose}
      aria-labelledby="picker-title"
      slotProps={{ paper: { sx: { width: 520, maxWidth: 'calc(100% - 32px)', m: 2 } } }}
    >
      {P && (
        <>
          <DialogTitle id="picker-title" variant="h6" component="h2" sx={{ pb: 1, overflowWrap: 'anywhere' }}>
            {P.pick} for {site}
          </DialogTitle>
          <DialogContent>
            {list === null && (
              <Box aria-busy="true">
                <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
                  Listing what the linked account can see…
                </Typography>
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} variant="text" height={32} />
                ))}
              </Box>
            )}
            {list !== null && list.length > 0 && (
              <>
                {list.length > 6 && (
                  <TextField
                    size="small"
                    fullWidth
                    label={`Find a ${P.thing}`}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    sx={{ mb: 1, mt: 0.5 }}
                  />
                )}
                <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 0.5 }}>
                  {pickerCaption(list.length, provider)}
                  {matches.length > SHOWN ? ` Showing the first ${SHOWN.toLocaleString('en-US')} that match. Type to narrow it.` : ''}
                </Typography>
                <RadioGroup value={choice} onChange={(e) => setChoice(e.target.value)} sx={{ maxHeight: 320, overflowY: 'auto', flexWrap: 'nowrap' }}>
                  {matches.slice(0, SHOWN).map((c) => (
                    <FormControlLabel
                      key={c.id}
                      value={c.id}
                      control={<Radio size="small" />}
                      label={<Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{c.label ?? c.id}</Typography>}
                    />
                  ))}
                </RadioGroup>
                {!matches.length && (
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    Nothing listed matches “{query.trim()}”.
                  </Typography>
                )}
              </>
            )}
            {list !== null && list.length === 0 && !line && (
              <Typography variant="body2">{pickerEmpty(provider)}</Typography>
            )}
            {line && (
              <Typography variant="body2" role="status" sx={{ mt: 1, color: line.tone ? SEVERITIES[line.tone].ink : 'text.primary' }}>
                {line.text}
              </Typography>
            )}
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 3, gap: 1 }}>
            <Button color="inherit" variant="text" size="small" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button variant="contained" size="small" onClick={save} disabled={saving || !choice || choice === current}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogActions>
        </>
      )}
    </Dialog>
  );
}

AssetPicker.propTypes = {
  current: PropTypes.string,
  onChanged: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
  onDown: PropTypes.func.isRequired,
  onSaved: PropTypes.func.isRequired,
  provider: PropTypes.string,
  site: PropTypes.string.isRequired,
  ws: PropTypes.string,
};
