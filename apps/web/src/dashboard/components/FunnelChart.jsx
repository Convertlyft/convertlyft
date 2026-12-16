import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { tinted } from '../internals/severity';
import { headline } from '../internals/funnelInsights';
import { readBusiestPage } from '../internals/funnelReads';
import { stoppedHref } from '../internals/stoppedVisits';
import { useLiveJson } from '../internals/useLiveJson';
import {
  LIMIT_LINE,
  convertedLine,
  countedAt as countedAtLine,
  finishSentence,
  funnelCsv,
  mostLostSentence,
  stepRows,
} from '../internals/funnelPage';
import FunnelSteps from './FunnelSteps';
import { EVIDENCE, FUNNEL_WORDS } from '../../../../../packages/db/src/owner-words';

// THE ANSWER, ABOVE THE FOLD (Funnels redesign, app audit 2026-09-30): the
// headline in the one rounding ("8 in 100 people finished", fix batch m3–4) with
// the people behind it, the "measured" evidence class and when it was counted;
// the prior window when compare is on; the one move that lost the biggest share
// of its people, in amber with its words; the steps; the converted line, the
// limit line and Export CSV. Every sentence is composed in internals/funnelPage.
//
// COLOUR GOES THROUGH internals/severity. Amber marks only the most-lost move;
// compare is never coloured — nothing here tests whether a change is real.

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function FunnelChart({
  counts,
  rows,
  medianSeconds,
  convertedEnd,
  device,
  countedAt,
  stored = false,
  headDelta,
  compareText,
  prior,
  ws,
  from,
  to,
  onNavigate,
}) {
  // CVL-388 S16 (QA-075): a page-group step's evidence is its type's busiest page, from the Page types room's own
  // read (one call, only when the funnel has such a step). null while it loads or when the read fails.
  const grouped = rows.some((r) => r.pageType);
  const { data: typed, error: typedError } = useLiveJson(grouped && ws ? `/page-types?ws=${ws}&from=${from}&to=${to}` : null);
  const tops = typed ? Object.fromEntries((typed.types ?? []).map((t) => [t.type, t.top?.visits > 0 ? t.top.path : null])) : typedError ? {} : null;
  const steps = stepRows(counts, rows, medianSeconds, prior).map((r) => (r.pageType && tops ? { ...r, top: tops[r.pageType] ?? null } : r));
  const head = headline(counts);
  const sentence = finishSentence(counts, rows, device);
  const lost = mostLostSentence(counts, rows);
  const converted = convertedLine(counts, rows, convertedEnd);
  // CVL-889 S5: each step's "Who stopped here?" opens Visits with these steps, days and device (the count's own).
  const stopHref = ws ? (at) => stoppedHref(ws, from, to, rows, device, at) : null;
  const openHeatmap = React.useCallback(
    async (filter) => onNavigate?.('heatmaps', { path: await readBusiestPage(ws, from, to, filter) }),
    [onNavigate, ws, from, to],
  );
  return (
    <Stack spacing={2}>
      <Box>
        <Stack direction="row" useFlexGap spacing={1.5} sx={{ flexWrap: 'wrap', alignItems: 'baseline', rowGap: 0.5 }}>
          {head && (
            <Typography variant="h4" component="p" sx={{ fontWeight: 700, fontSize: { xs: '1.5rem', sm: '1.75rem' } }}>
              {head}
            </Typography>
          )}
          {headDelta && <Chip size="small" variant="outlined" label={headDelta.label} sx={{ alignSelf: 'center' }} />}
          {sentence && (
            <Typography variant="body1" sx={{ flexBasis: { xs: '100%', lg: 'auto' } }}>
              {sentence}
            </Typography>
          )}
          {/* CVL-580: the note wraps; on a phone "…today so far is added live." ran past the card's edge. */}
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', alignSelf: 'center', minWidth: 0 }}>
            <Chip size="small" variant="outlined" label={EVIDENCE.measured} />
            {(stored || countedAt) && (
              <Typography variant="caption" sx={{ color: 'text.secondary', whiteSpace: { xs: 'normal', sm: 'nowrap' }, minWidth: 0 }}>
                {stored ? FUNNEL_WORDS.storedDays : countedAtLine(countedAt)}
              </Typography>
            )}
          </Stack>
        </Stack>
        {compareText && (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.75, maxWidth: '90ch' }}>
            {compareText}
          </Typography>
        )}
      </Box>
      {lost && (
        <Box role="note" sx={{ ...tinted('warn'), borderRadius: 1.5, px: 1.5, py: 1 }}>
          <Typography variant="body2" sx={{ color: 'inherit', fontWeight: 600 }}>
            {lost}
          </Typography>
        </Box>
      )}
      <FunnelSteps rows={steps} onHeatmap={onNavigate ? openHeatmap : null} ws={ws} days={{ from, to }} stopHref={stopHref} />
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ justifyContent: 'space-between', alignItems: { md: 'flex-end' } }}>
        <Box sx={{ maxWidth: '75ch' }}>
          {converted && (
            <Typography variant="body2" sx={{ color: 'text.secondary', mb: 0.5 }}>
              {converted}
            </Typography>
          )}
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
            {LIMIT_LINE}
          </Typography>
        </Box>
        <Button size="small" onClick={() => download('funnel.csv', funnelCsv(steps))} sx={{ alignSelf: 'flex-start', flexShrink: 0 }}>
          Export CSV
        </Button>
      </Stack>
    </Stack>
  );
}

FunnelChart.propTypes = {
  compareText: PropTypes.string,
  convertedEnd: PropTypes.number,
  countedAt: PropTypes.instanceOf(Date),
  stored: PropTypes.bool,
  counts: PropTypes.array.isRequired,
  device: PropTypes.string,
  from: PropTypes.string,
  headDelta: PropTypes.shape({ label: PropTypes.string }),
  medianSeconds: PropTypes.array,
  onNavigate: PropTypes.func,
  prior: PropTypes.array,
  rows: PropTypes.array.isRequired,
  to: PropTypes.string,
  ws: PropTypes.string,
};
