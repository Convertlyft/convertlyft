import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { fmtDate, fmtNum } from '../../format';
import { firstCheckLine, marketLabel } from '../../markets';
import { SEO_ROOM } from '../../../../../../../../packages/db/src/owner-words';

/**
 * App touch-ups #10 — the Rank tracking states the room did not say:
 * when the first check runs, checks from a market the site moved away from,
 * keywords never found, and where each keyword came from. Every figure here is
 * a stored row (indexed); nothing is estimated.
 */

/** "Not in the top 100 on any of 9 checks." */
export function neverFoundLine(nf) {
  if (!nf) return null;
  return `Not in the top ${fmtNum(nf.depth)} on any of ${fmtNum(nf.checks)} checks.`;
}

/** "Added by you 12 Oct 2026" / "Suggested 12 Oct 2026"; null when no record exists (tracked before it was kept). */
export function sourceLine(row) {
  if (!row?.source) return null;
  return `${row.source === 'suggested' ? 'Suggested' : 'Added by you'} ${fmtDate(row.addedAt)}`;
}

/** The first-check sentence under the header, when this market has no check yet. */
export function FirstCheckNote({ meta }) {
  if (!meta?.firstCheck) return null;
  const line = firstCheckLine(meta.nextCheckAt, meta.schedule);
  if (!line) return null;
  return <Typography variant="body2" sx={{ mb: 2 }}>{line}</Typography>;
}
FirstCheckNote.propTypes = { meta: PropTypes.object };

/** The keyword cell: the search, where it came from, and "never found" (its Remove is in the row's "⋯" menu). */
export function KeywordCell({ row }) {
  const origin = sourceLine(row);
  const never = neverFoundLine(row.neverFound);
  return (
    <Box>
      <Box component="span">{row.keyword}</Box>
      {origin ? <Typography variant="caption" component="div" sx={{ color: 'text.secondary' }}>{origin}</Typography> : null}
      {/* CVL-482 1.13 (owner Q16): spend follows movement — missed by two deep checks running, read every 4 weeks. */}
      {row.monthly ? <Typography variant="caption" component="div" data-rank="monthly" sx={{ color: 'text.secondary', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{SEO_ROOM.checkedEvery4Weeks}</Typography> : null}
      {never ? (
        <Typography variant="caption" component="div" sx={{ color: 'text.secondary' }}>
          {/* CVL-763 follow-up (UX review a2#4): Remove is in the row's "⋯" menu on a computer too (rowMenuDesktop), not a
              red button on every row. */}
          {never}
        </Typography>
      ) : null}
    </Box>
  );
}
KeywordCell.propTypes = { row: PropTypes.object.isRequired };

/**
 * Checks taken in a market the site no longer tracks, greyed and labelled:
 * they were measured and paid for, and hiding them made the room read
 * "waiting for first check" over weeks of history.
 */
export function EarlierChecks({ earlier }) {
  if (!earlier?.rows?.length) return null;
  const from = marketLabel(earlier.market);
  // "Switched" only when the stored dates prove it: the old market's last check came before
  // the current market was added. Otherwise (a market removed, or no date stored) plain words.
  const switched = Boolean(earlier.switchedOn);
  const title = switched ? `Earlier checks in ${from}` : `Earlier checks in ${from}, a market you no longer track.`;
  const when = switched
    ? `From before you switched to ${marketLabel(earlier.switchedTo)} on ${fmtDate(earlier.switchedOn)}.`
    : `Last checked ${fmtDate(earlier.lastCheck)}.`;
  return (
    <Card variant="outlined" component="section" aria-label={`Earlier checks in ${from}`} sx={{ p: 2, mt: 2, color: 'text.secondary', bgcolor: 'action.hover' }}>
      <Typography component="h2" variant="subtitle1" sx={{ color: 'text.secondary' }}>{title}</Typography>
      <Typography variant="body2" sx={{ mb: 1 }}>{when} {fmtNum(earlier.checks)} check{earlier.checks === 1 ? '' : 's'}; the latest reading for each keyword.</Typography>
      <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 0, listStyle: 'none' }}>
        {earlier.rows.map((r) => (
          <Stack component="li" key={r.keyword} direction={{ xs: 'column', sm: 'row' }} spacing={{ sm: 2 }} sx={{ fontSize: 14 }}>
            <Box sx={{ flexGrow: 1 }}>{r.keyword}</Box>
            <Box>{r.neverFound ? neverFoundLine(r.neverFound) : r.position == null ? `not in the top ${fmtNum(r.depth)} on ${fmtDate(r.checkedOn)}` : `position ${r.position} on ${fmtDate(r.checkedOn)}`}</Box>
          </Stack>
        ))}
      </Stack>
    </Card>
  );
}
EarlierChecks.propTypes = { earlier: PropTypes.object };
