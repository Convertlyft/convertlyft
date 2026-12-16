import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import { dayLabel } from '../../../../../../packages/db/src/alert-copy';
import { kindCounts, sortLive } from '../../internals/alert-history';
import AlertLiveRow from './AlertLiveRow';

/**
 * "On (n)" (app audit 2026-09-30, 06-follow-up/alerts): every alert that is
 * on, happening first, then missed, not checked, snoozed and quiet. Nothing
 * caps how many rules a site has, so past ten the list shows its first ten,
 * with filter chips that carry full counts and "Show all".
 */

export const PAGE_ROWS = 10;

const FILTERS = [
  ['all', () => 'All'],
  ['firing', () => 'Happening'],
  ['missed', (y) => `Missed ${y}`],
  ['notchecked', (y) => `Not checked for ${y}`],
  ['snoozed', () => 'Snoozed'],
  ['quiet', () => 'Quiet'],
];

export default function AlertOnSection({ live, byRule, now, ctl, flashId }) {
  const [filter, setFilter] = React.useState('all');
  const [showAll, setShowAll] = React.useState(false);
  if (live.length === 0) return null;
  const counts = kindCounts(live.map((e) => e.model));
  const sorted = sortLive(live);
  const list = filter === 'all' ? sorted : sorted.filter((e) => e.model.kind === filter);
  const shown = showAll ? list : list.slice(0, PAGE_ROWS);
  const n = live.length.toLocaleString('en-US');
  const y = dayLabel(live[0].model.yest);
  const long = live.length > PAGE_ROWS;
  return (
    <Box component="section" aria-label={`On (${n})`} sx={{ mb: 3 }}>
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>On ({n})</Typography>
      {long && (
        <>
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mb: 1 }}>
            Happening first, then the ones whose check we missed, then the ones we could not check, then snoozed and quiet. The first {PAGE_ROWS} show here.
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mb: 1 }}>
            {FILTERS.map(([k, label]) => (
              <Button
                key={k}
                size="small"
                variant={filter === k ? 'contained' : 'outlined'}
                aria-pressed={filter === k}
                onClick={() => { setFilter(k); setShowAll(false); }}
              >
                {label(y)} {(counts[k] ?? 0).toLocaleString('en-US')}
              </Button>
            ))}
          </Box>
        </>
      )}
      <Card variant="outlined" sx={{ p: 0 }}>
        {shown.map((e) => (
          <AlertLiveRow key={e.rule.id} rule={e.rule} model={e.model} checks={byRule.get(e.rule.id) ?? []} now={now} ctl={ctl} flash={flashId === e.rule.id} />
        ))}
        {shown.length === 0 && (
          <Typography variant="body2" sx={{ color: 'text.secondary', p: 2 }}>None in this state.</Typography>
        )}
        {list.length > shown.length && (
          <Box sx={{ p: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
            <Button size="small" onClick={() => setShowAll(true)}>Show all {list.length.toLocaleString('en-US')} alerts</Button>
          </Box>
        )}
      </Card>
    </Box>
  );
}

AlertOnSection.propTypes = {
  byRule: PropTypes.instanceOf(Map).isRequired,
  ctl: PropTypes.object.isRequired,
  flashId: PropTypes.string,
  live: PropTypes.array.isRequired,
  now: PropTypes.string.isRequired,
};
