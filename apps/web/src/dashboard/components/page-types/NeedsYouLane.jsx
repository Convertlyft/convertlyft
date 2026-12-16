import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import {
  LANE_ORDER, LANE_TITLE, LANE_WHY, NO_RIGHT_TO_SET, OR_WORD, OTHER_TYPE, PAGE_TYPE_NAMES, RIGHTS_UNKNOWN, TRY_AGAIN,
  markAs, otherFor, pagesWord, showMore, showingOf, visitsWord, whyFor,
} from '../../internals/pageTypesCopy';
import { TYPE_ORDER } from '../../internals/pageTypesPage';

/**
 * THE NEEDS YOU LANE (PT8; the Errors room's unknown lane grammar, ARCHITECTURE R9 — built on its
 * pattern, not a reuse of it). Every page that reads two ways, most visited first: its visits, its
 * address, the two readings as one-click buttons in the fixed type order, the page facts behind
 * each underneath, and Other… for any of the 16. It never folds — it is a question about each page it holds, not
 * a count — and it is gone when it holds none, mid-crawl too (no heading over nothing). A seat without the Tasks right sees the pages and one
 * sentence, never a button that would only be refused.
 *
 * Each button says which page it answers for ("Mark /pages/bespoke as Service pages"), so a button
 * read aloud is never ambiguous. When a row leaves after an answer, focus moves to the first button of
 * the row that took its place, else the one above; when the last one leaves, `onEmptied` places it.
 */
const PAGE = 25;

function OtherMenu({ row, onAnswer }) {
  const [anchor, setAnchor] = React.useState(null);
  const id = `pt-other-${row.path}`;
  return (
    <>
      <Button
        size="small"
        aria-label={otherFor(row.path)}
        aria-haspopup="menu"
        aria-controls={anchor ? id : undefined}
        aria-expanded={anchor ? 'true' : undefined}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{ minHeight: { xs: 44, sm: 30 } }}
      >
        {OTHER_TYPE}
      </Button>
      <Menu id={id} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {TYPE_ORDER.map((t) => (
          <MenuItem key={t} onClick={(e) => { setAnchor(null); onAnswer(row, t, { keyboard: e.detail === 0 }); }}>
            {PAGE_TYPE_NAMES[t]}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
OtherMenu.propTypes = { onAnswer: PropTypes.func.isRequired, row: PropTypes.object.isRequired };

/** The two readings: one-click buttons for a seat that may answer, their names otherwise. */
function Readings({ row, mayAct, onAnswer }) {
  const names = (row.candidates ?? []).map((t) => [t, PAGE_TYPE_NAMES[t] ?? t]);
  if (!mayAct) return <Typography variant="body2" sx={{ mt: 0.5 }}>{names.map(([, name]) => name).join(` ${OR_WORD} `)}</Typography>;
  return (
    <Stack direction="row" useFlexGap sx={{ mt: 1, flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
      {names.map(([t, name]) => (
        <Button
          key={t}
          size="small"
          variant="outlined"
          aria-label={markAs(row.path, name)}
          onClick={(e) => onAnswer(row, t, { keyboard: e.detail === 0 })}
          sx={{ minHeight: { xs: 44, sm: 30 } }}
        >
          {name}
        </Button>
      ))}
      {/* Set apart from the two readings, so Other… is never taken for a reading of type Other. */}
      <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />
      <OtherMenu row={row} onAnswer={onAnswer} />
    </Stack>
  );
}
Readings.propTypes = { mayAct: PropTypes.bool, onAnswer: PropTypes.func, row: PropTypes.object.isRequired };

/** Under the readings, what each one rests on: "Booking: Has a booking calendar." Page facts only. */
function Whys({ row }) {
  const lines = (row.candidates ?? []).filter((t) => whyFor(row.facts, t));
  if (lines.length === 0) return null;
  return (
    <Box sx={{ mt: 0.75 }}>
      {lines.map((t) => (
        <Typography key={t} variant="caption" component="p" sx={{ color: 'text.secondary', m: 0 }}>
          <Box component="span" sx={{ fontWeight: 600 }}>{`${PAGE_TYPE_NAMES[t] ?? t}:`}</Box> {whyFor(row.facts, t)}
        </Typography>
      ))}
    </Box>
  );
}
Whys.propTypes = { row: PropTypes.object.isRequired };

export default function NeedsYouLane({
  rows, total, mayAct, rightsKnown, rightsFailed, onRetryRights, onAnswer, onEmptied, showVisits = true,
}) {
  const [shown, setShown] = React.useState(PAGE);
  const listRef = React.useRef(null);
  const pending = React.useRef(null);
  const n = rows.length;

  // The row answered has left: focus the row in its place, the one above, or let the room place it.
  React.useEffect(() => {
    if (pending.current == null) return;
    const at = pending.current;
    pending.current = null;
    const items = listRef.current ? [...listRef.current.querySelectorAll(':scope > li')] : [];
    const next = items[Math.min(at, items.length - 1)];
    const button = next?.querySelector('button');
    if (button) button.focus();
    else onEmptied?.();
  }, [n, onEmptied]);

  const answer = (row, type, how) => {
    pending.current = rows.findIndex((r) => r.path === row.path);
    onAnswer(row, type, how);
  };

  if (n === 0) return null;
  const actable = mayAct && rightsKnown;
  return (
    <Box component="section" data-lane="needs-you" aria-labelledby="pt-lane-title" sx={{ mt: 3 }}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
        <Typography id="pt-lane-title" component="h3" variant="subtitle1" tabIndex={-1} sx={{ fontWeight: 700 }}>{LANE_TITLE}</Typography>
        <Typography variant="subtitle1" component="span" sx={{ color: 'text.secondary' }}>{pagesWord(total ?? n)}</Typography>
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: '76ch' }}>
        {LANE_WHY}
        {showVisits ? ` ${LANE_ORDER}` : ''}
        {rightsKnown && !mayAct ? ` ${NO_RIGHT_TO_SET}` : ''}
      </Typography>
      {!rightsKnown && rightsFailed && (
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: 1, flexWrap: 'wrap', mt: 1 }}>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{RIGHTS_UNKNOWN}</Typography>
          {onRetryRights && <Button size="small" onClick={onRetryRights} sx={{ minHeight: { xs: 40, sm: 0 } }}>{TRY_AGAIN}</Button>}
        </Stack>
      )}
      {(
        <Box component="ul" ref={listRef} sx={{ p: 0, m: 0, mt: 1.5 }}>
          {rows.slice(0, shown).map((row) => (
            <Box
              component="li"
              key={row.path}
              data-path={row.path}
              sx={{
                listStyle: 'none', py: 1.5, borderTop: '1px solid', borderColor: 'divider',
                display: 'grid', columnGap: 2, rowGap: 1,
                gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: showVisits ? '110px minmax(0, 1fr)' : 'minmax(0, 1fr)' },
              }}
            >
              {showVisits && (
                <Typography variant="body2" sx={{ fontWeight: 700 }}>{visitsWord(row.visits ?? 0)}</Typography>
              )}
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{row.path}</Typography>
                <Readings row={row} mayAct={actable} onAnswer={answer} />
                <Whys row={row} />
              </Box>
            </Box>
          ))}
        </Box>
      )}
      {n > shown && (
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: 1, flexWrap: 'wrap', py: 1, borderTop: '1px solid', borderColor: 'divider' }}>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{showingOf(Math.min(shown, n), n)}</Typography>
          <Button size="small" onClick={() => setShown(shown + PAGE)} sx={{ minHeight: { xs: 40, sm: 0 } }}>{showMore(Math.min(PAGE, n - shown))}</Button>
        </Stack>
      )}
    </Box>
  );
}

NeedsYouLane.propTypes = {
  mayAct: PropTypes.bool,
  onAnswer: PropTypes.func.isRequired,
  onEmptied: PropTypes.func,
  onRetryRights: PropTypes.func,
  rightsFailed: PropTypes.bool,
  rightsKnown: PropTypes.bool,
  rows: PropTypes.array.isRequired,
  showVisits: PropTypes.bool,
  total: PropTypes.number,
};
