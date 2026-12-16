import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import Skeleton from '@mui/material/Skeleton';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { useLiveJson } from '../../internals/useLiveJson';
import { CONNECT_BASE } from '../../internals/channels-logic';
import {
  ALSO_NEW, ALSO_NEW_HELP, APPLY, CANT_COUNT, COUNTING, FOR_EXAMPLE, NOT_NOW, TRY_AGAIN, exampleLine, keptLine, matchLine,
  setFailure, similarQuestion, similarVisits,
} from '../../internals/pageTypesCopy';

/**
 * SHOW ME (PT9; the QuickBooks / Monarch "apply to similar" preview, owner ruling F-Q6). Before
 * anything changes, what the owner's answer would do: how many pages match and how many change, up
 * to ten of them with what each becomes, "Also new pages like these" (on by default: pages a later
 * crawl finds there), the pages they confirmed one at a time (never changed), and the visits those
 * pages had — measured, with the denominator and the window. Apply is one change, undone in one go.
 *
 * Loaded on demand (React.lazy in SimilarFlow.jsx): most visits to the room never open it.
 */
export function SimilarPreview({ preview, suggest, includeFuture, onToggle }) {
  const visits = similarVisits(preview.visits);
  return (
    <Box>
      <Typography variant="body1" sx={{ fontWeight: 600 }}>{matchLine(preview.matches, preview.wouldChange)}</Typography>
      {preview.examples?.length > 0 && (
        <>
          <Typography variant="caption" component="h3" sx={{ color: 'text.secondary', mt: 1.5, display: 'block', fontWeight: 600 }}>{FOR_EXAMPLE}</Typography>
          <Box component="ul" sx={{ p: 0, m: 0 }}>
            {preview.examples.map((e) => (
              <Box component="li" key={e.path} sx={{ listStyle: 'none', py: 0.75, borderTop: '1px solid', borderColor: 'divider' }}>
                <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{e.path}</Typography>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>{exampleLine(e, suggest.type)}</Typography>
              </Box>
            ))}
          </Box>
        </>
      )}
      <Divider sx={{ my: 1.5 }} />
      <FormControlLabel
        control={<Switch size="small" checked={includeFuture} onChange={(e) => onToggle(e.target.checked)} />}
        label={ALSO_NEW}
      />
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0 }}>{ALSO_NEW_HELP}</Typography>
      {preview.keptConfirmed > 0 && <Typography variant="body2" sx={{ mt: 1.5 }}>{keptLine(preview.keptConfirmed)}</Typography>}
      {visits && <Typography variant="caption" component="p" data-evidence="measured" sx={{ color: 'text.secondary', mt: 1.5 }}>{visits}</Typography>}
    </Box>
  );
}

SimilarPreview.propTypes = {
  includeFuture: PropTypes.bool,
  onToggle: PropTypes.func.isRequired,
  preview: PropTypes.object.isRequired,
  suggest: PropTypes.object.isRequired,
};

export default function ApplySimilarDialog({ ws, suggest, onClose, onApplied }) {
  const titleId = React.useId();
  // PT24: a question about one of your own types previews and applies with it.
  const customId = suggest.customType?.id ?? null;
  const { data, error, retry } = useLiveJson(`${CONNECT_BASE}/connect/page-types/preview?ws=${encodeURIComponent(ws)}`
    + `&kind=${encodeURIComponent(suggest.kind)}&pattern=${encodeURIComponent(suggest.pattern)}&type=${encodeURIComponent(suggest.type)}`
    + (customId ? `&custom_type_id=${encodeURIComponent(customId)}` : ''));
  const [includeFuture, setIncludeFuture] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(null);

  const apply = async () => {
    setBusy(true);
    setFailed(null);
    const res = await connectCall('/connect/page-types/rules', {
      method: 'POST',
      body: {
        ws, kind: suggest.kind, pattern: suggest.pattern, type: suggest.type, include_future: includeFuture, example: suggest.example,
        ...(customId ? { custom_type_id: customId } : {}),
      },
    });
    setBusy(false);
    if (res.status !== 200 || !res.body?.batch_id) { setFailed(setFailure(res)); return; }
    onApplied({ batchId: res.body.batch_id, changed: res.body.changed ?? [], changes: res.body.changes ?? [] });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      aria-labelledby={titleId}
      fullWidth
      maxWidth="sm"
      sx={{ '& .MuiDialog-paper': { m: { xs: 2, sm: 4 }, width: { xs: 'calc(100% - 32px)', sm: undefined } } }}
    >
      <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>{similarQuestion(suggest, suggest.type)}</DialogTitle>
      <DialogContent>
        {data ? (
          <SimilarPreview preview={data} suggest={suggest} includeFuture={includeFuture} onToggle={setIncludeFuture} />
        ) : error ? (
          <Box>
            <Typography variant="body2">{CANT_COUNT}</Typography>
            <Button size="small" variant="outlined" onClick={retry} sx={{ mt: 1 }}>{TRY_AGAIN}</Button>
          </Box>
        ) : (
          <Box role="status" aria-busy="true" aria-label={COUNTING}>
            <Skeleton variant="text" width="60%" height={28} />
            {[0, 1, 2].map((i) => <Skeleton key={i} variant="text" width="80%" />)}
          </Box>
        )}
        {failed && <Typography role="alert" variant="body2" sx={{ color: 'error.main', mt: 1.5 }}>{failed}</Typography>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button color="inherit" onClick={onClose} sx={{ minHeight: { xs: 44, sm: 0 } }}>{NOT_NOW}</Button>
        {/* Outlined, as every action in the room: the theme's filled button loses contrast when focused on dark. */}
        <Button
          variant="outlined"
          onClick={apply}
          disabled={!data || busy || !(data.wouldChange > 0 || includeFuture)}
          sx={{ minHeight: { xs: 44, sm: 0 } }}
        >
          {APPLY}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

ApplySimilarDialog.propTypes = {
  onApplied: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
  suggest: PropTypes.object.isRequired,
  ws: PropTypes.string.isRequired,
};
