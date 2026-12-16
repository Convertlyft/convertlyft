import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';

// THE CHANGE SUMMARY RAIL (pricing spec §5.1): before any press that charges —
// a new plan, an upgrade, a switch of interval — the new cost, what changes,
// what is charged when, the tax line, and one button. The sentences are
// plans-logic.js's `changeSummary`; this file lays them out.

export default function ChangeSummary({ summary, busy, onConfirm, onBack }) {
  // The rail renders under all three plan cards; on a phone that is screens below
  // the press that opened it (walked 2026-10-14). Bring it into view and focus it.
  const ref = React.useRef(null);
  React.useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    ref.current?.focus?.({ preventScroll: true });
  }, [summary.cost]);
  return (
    <Card ref={ref} tabIndex={-1} variant="outlined" sx={{ mt: 2, borderColor: SEVERITIES.info.ink }} aria-live="polite">
      <CardContent>
        <Typography variant="subtitle2">Changes summary</Typography>
        <Typography variant="h6" sx={{ mt: 0.5 }}>{summary.cost}</Typography>
        {summary.lines.map((line) => (
          <Typography key={line} variant="body2">{line}</Typography>
        ))}
        {summary.promo && <Typography variant="body2" sx={{ mt: 0.5 }}>{summary.promo}</Typography>}
        <Typography variant="body2" sx={{ mt: 1 }}>{summary.billing}</Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{summary.tax}</Typography>
        <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
          <Button size="small" variant="contained" disabled={busy !== ''} onClick={onConfirm}>
            {busy !== '' ? 'Working…' : summary.button}
          </Button>
          <Button color="inherit" size="small" variant="text" disabled={busy !== ''} onClick={onBack}>Back</Button>
        </Stack>
      </CardContent>
    </Card>
  );
}

ChangeSummary.propTypes = {
  busy: PropTypes.string.isRequired,
  onBack: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired,
  summary: PropTypes.object.isRequired,
};
