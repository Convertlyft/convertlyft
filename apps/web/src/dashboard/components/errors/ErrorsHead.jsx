import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Skeleton from '@mui/material/Skeleton';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import EmptyState from '../../internals/components/EmptyState';
import AnswerBanner from '../../blocks/AnswerBanner';
import Tile from '../../blocks/Tile';
import TileRow from '../../blocks/TileRow';
import { ERROR_LANES } from '../../../../../../packages/db/src/owner-words';
import { LIMIT, caughtUp, full } from '../../internals/errorsCopy';
import {
  LOADING_LABEL,
  MEASURED,
  MEASURED_TITLE,
  ORDER_CAPTION,
  SIGN_IN,
  TAB_ERRORS,
  TAB_SET_ASIDE,
  TRY_AGAIN,
  headlineLines,
  listFailure,
} from '../../internals/errorsList';

// The top of the Errors list (redesign, app audit 2026-09-30, 03-fix/errors/brief.json A–B): the
// headline of the problems in the owner's own code that reached people who stayed, marked `measured`,
// with the rest of the lane and the limit in the same breath; then the two tabs, Errors and Set aside,
// each with its count, the one dated rollout line beside them, and the order named once. While /errors
// is out, the list's own shape; if it fails, the sentence for its cause and the way out.

/** A3–A5, or the all-caught-up state (§9.5) when there is nothing in Your code and nothing unplaced. */
export function Headline({ data }) {
  const lanes = data.lanes ?? {};
  if (!lanes.yours && !lanes.cantSee) {
    return (
      <Box data-headline="caught-up" sx={{ mt: 2 }}>
        <EmptyState align="left">
          {caughtUp(data.window, lanes.appMaker ?? 0)} {LIMIT}
        </EmptyState>
      </Box>
    );
  }
  const split = Number.isInteger(data.yoursEngaged);
  const { lead, also } = headlineLines({
    yours: lanes.yours ?? 0,
    stayed: split ? data.yoursEngaged : null,
    fold: split && Number.isInteger(data.yoursUnengaged) ? data.yoursUnengaged : 0,
  });
  return (
    <Box data-headline="yours" sx={{ mt: 2 }}>
      {/* S7-2 (Look C layer 1): the lead is the room's answer, then the three lanes as tiles. */}
      <AnswerBanner>
        {lead}
        {split && (
          <Chip
            component="span"
            size="small"
            variant="outlined"
            label={MEASURED}
            title={MEASURED_TITLE}
            sx={{ ml: 1, height: 20, fontSize: 11, fontWeight: 500, verticalAlign: '2px', fontFamily: 'monospace' }}
          />
        )}
      </AnswerBanner>
      {also && <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{also}</Typography>}
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{LIMIT}</Typography>
      <Box sx={{ mt: 2 }}>
        <TileRow>
          <Tile label={ERROR_LANES.yours} value={full(lanes.yours ?? 0)} />
          <Tile label={ERROR_LANES.appMaker} value={full(lanes.appMaker ?? 0)} />
          <Tile label={ERROR_LANES.cantSee} value={full(lanes.cantSee ?? 0)} />
        </TileRow>
      </Box>
    </Box>
  );
}
Headline.propTypes = { data: PropTypes.object.isRequired };

// The space is a real one, so the tab is named "Errors 216" aloud, not "Errors216".
const tabLabel = (word, n) => (
  <span>
    {word}{' '}
    <Box component="span" sx={{ ml: 0.25, fontWeight: 400, color: 'text.secondary' }}>{full(n)}</Box>
  </span>
);

/** B and B2: the two tabs with their counts, the rollout line beside them, and the order, named. */
export function ErrorsTabs({ tab, onTab, errorsN, setAsideN, rollout, showOrder }) {
  return (
    <>
      <Box
        sx={{ mt: 2, display: { xs: 'block', sm: 'flex' }, alignItems: 'flex-end', justifyContent: 'space-between', columnGap: 2,
          flexWrap: 'wrap', borderBottom: { sm: '1px solid' }, borderColor: { sm: 'divider' } }}
      >
        <Tabs
          value={tab}
          onChange={(_e, v) => onTab(v)}
          aria-label="Errors"
          variant="standard"
          sx={{ minHeight: 44, borderBottom: { xs: '1px solid', sm: 0 }, borderColor: { xs: 'divider' },
            // Phone: two equal tabs across the full width (MUI 9 names the row `.MuiTabs-list`).
            '& .MuiTabs-list': { display: { xs: 'grid', sm: 'flex' }, gridTemplateColumns: '1fr 1fr' } }}
        >
          <Tab value="errors" label={tabLabel(TAB_ERRORS, errorsN)} id="errors-tab-errors" aria-controls="errors-panel" sx={{ minHeight: 44, textTransform: 'none' }} />
          <Tab value="aside" label={tabLabel(TAB_SET_ASIDE, setAsideN)} id="errors-tab-aside" aria-controls="errors-panel" sx={{ minHeight: 44, textTransform: 'none' }} />
        </Tabs>
        {rollout}
      </Box>
      {showOrder && (
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1.25 }}>{ORDER_CAPTION}</Typography>
      )}
    </>
  );
}
ErrorsTabs.propTypes = {
  errorsN: PropTypes.number.isRequired,
  onTab: PropTypes.func.isRequired,
  rollout: PropTypes.node,
  setAsideN: PropTypes.number.isRequired,
  showOrder: PropTypes.bool,
  tab: PropTypes.oneOf(['errors', 'aside']).isRequired,
};

/** The list's own shape while /errors is out: a headline, two captions, the tabs, a lane and six rows. */
export function ErrorsSkeleton() {
  const row = (i) => (
    <Box key={i} sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr) 40px', sm: 'minmax(0,1fr) 220px 150px' }, columnGap: 2, py: 1.75, borderTop: '1px solid', borderColor: 'divider' }}>
      <Box>
        <Skeleton variant="rounded" width={84} height={18} sx={{ borderRadius: 9 }} />
        <Skeleton variant="text" width="62%" />
      </Box>
      <Box sx={{ display: { xs: 'none', sm: 'flex' }, flexDirection: 'column', alignItems: 'flex-end' }}>
        <Skeleton variant="text" width={120} />
        <Skeleton variant="text" width={150} height={12} />
      </Box>
      <Skeleton variant="rounded" sx={{ ml: 'auto', width: { xs: 32, sm: 120 }, height: { xs: 32, sm: 28 }, borderRadius: { xs: 16, sm: 1 } }} />
    </Box>
  );
  return (
    <Box role="status" aria-busy="true" aria-label={LOADING_LABEL} sx={{ mt: 2 }}>
      <Skeleton variant="text" width="56%" height={24} />
      <Skeleton variant="text" width="72%" />
      <Skeleton variant="text" width="64%" />
      <Skeleton variant="rounded" width={200} height={28} sx={{ mt: 2 }} />
      <Skeleton variant="text" width={140} height={22} sx={{ mt: 2.5 }} />
      {[0, 1, 2, 3, 4, 5].map(row)}
    </Box>
  );
}

/** A failed /errors read, by its cause, with the one way out. */
export function ErrorsFailure({ status, onRetry, onSignIn }) {
  const f = listFailure(status);
  return (
    <Box sx={{ mt: 2.5 }}>
      <Typography variant="body2">{f.text}</Typography>
      {f.signIn && <Button size="small" variant="outlined" onClick={onSignIn} sx={{ mt: 1.5, minHeight: { xs: 44, sm: 0 } }}>{SIGN_IN}</Button>}
      {f.retry && onRetry && <Button size="small" variant="outlined" onClick={onRetry} sx={{ mt: 1.5, minHeight: { xs: 44, sm: 0 } }}>{TRY_AGAIN}</Button>}
    </Box>
  );
}
ErrorsFailure.propTypes = { onRetry: PropTypes.func, onSignIn: PropTypes.func, status: PropTypes.number };
