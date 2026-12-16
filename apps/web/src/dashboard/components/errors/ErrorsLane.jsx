import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Collapse from '@mui/material/Collapse';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { full } from '../../internals/errorsCopy';
import {
  BADGE_STATUSES,
  BADGE_SUFFIX,
  HIDE_FOLD,
  MORE_FAILED,
  SHOW_FOLD,
  SHOW_LESS,
  foldLine,
  groupKey,
  laneGroups,
  showAll,
  showMore,
  showingOf,
} from '../../internals/errorsList';
import { IssueRow, StatusHeading } from './IssueList';

// One lane of the Errors list (Task 18; spec §9.1; redesigned from the app audit 2026-09-30,
// 03-fix/errors/brief.json changes 1, 2, 6 and 16). Its name and the payload's count, then its issues
// grouped by status. Each group lists the rows that reached a visit with time on the page, in the
// payload's order, one page at a time; the rest of the lane — seen only in visits where no time on the
// page was recorded — sits in its fold at the end, behind one line, never dropped. Tell the app maker
// (CVL-388 S20: apps and the platform) opens collapsed, to one sentence: the owner's own code can change neither.

const PAGE = 25;

/** "Showing 25 of 9,640 · Show 25 more", for a group that holds more than it lists. */
function GroupPager({ shown, n, state, onMore }) {
  if (shown >= n) return null;
  const busy = state === 'busy';
  return (
    <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: 1, flexWrap: 'wrap', py: 1, borderTop: '1px solid', borderColor: 'divider' }}>
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
        {showingOf(shown, n)}
      </Typography>
      <Button size="small" onClick={onMore} disabled={busy} aria-busy={busy ? 'true' : undefined} sx={{ minHeight: { xs: 40, sm: 0 } }}>
        {showMore(Math.min(PAGE, n - shown))}
      </Button>
      {state === 'failed' && (
        <Typography variant="caption" role="status" sx={{ color: 'text.secondary' }}>{MORE_FAILED}</Typography>
      )}
    </Stack>
  );
}
GroupPager.propTypes = { n: PropTypes.number.isRequired, onMore: PropTypes.func.isRequired, shown: PropTypes.number.isRequired, state: PropTypes.string };

function Groups({ lane, part, issues, counts, statusCounts, badge, more, renderAction, renderCopy, refYear }) {
  const fold = part === 'fold';
  return laneGroups(issues, lane, part, counts, statusCounts).map((g) => {
    const key = groupKey(part, g.key);
    const lastPos = g.issues.reduce((m, it) => Math.max(m, it.pos ?? 0), 0);
    return (
      <Box key={g.key}>
        <StatusHeading status={g} fold={fold} suffix={badge && !fold && BADGE_STATUSES.has(g.key) ? BADGE_SUFFIX : ''} />
        {g.issues.length > 0 && (
          <Box component="ul" sx={{ p: 0, m: 0 }}>
            {g.issues.map((it) => (
              <IssueRow key={it.fingerprint} it={it} refYear={refYear} action={renderCopy ? renderCopy(it) : null}>
                {renderAction ? renderAction(it) : null}
              </IssueRow>
            ))}
          </Box>
        )}
        {more && (
          <GroupPager
            shown={g.issues.length}
            n={g.n}
            state={more.state(lane, key)}
            onMore={() => more.load(lane, key, Math.ceil(lastPos / PAGE) * PAGE)}
          />
        )}
      </Box>
    );
  });
}

const sumOf = (o) => Object.values(o ?? {}).reduce((a, n) => a + (Number.isInteger(n) ? n : 0), 0);

export default function ErrorsLane({
  lane, title, total, issues, counts, statusCounts, intro, caption, badge = false, folds = true,
  more, renderAction, renderCopy, refYear,
}) {
  const [open, setOpen] = React.useState(!caption);
  const [foldOpen, setFoldOpen] = React.useState(false);
  const mine = issues.filter((it) => it.lane === lane);
  if (mine.length === 0 && !total) return null;
  const foldN = !folds ? 0 : counts ? sumOf(counts.fold) : mine.filter((it) => it.part === 'fold' || (it.part == null && it.engaged === 0)).length;
  const shared = { lane, issues: mine, counts, statusCounts, more, renderAction, renderCopy, refYear };
  const body = (
    <>
      <Groups {...shared} part="main" badge={badge} />
      {foldN > 0 && (
        <>
          <Stack
            direction="row"
            data-fold={lane}
            useFlexGap
            sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, py: 1.25, borderTop: '1px dashed', borderColor: 'divider' }}
          >
            <Typography variant="body2">{foldLine(foldN)}</Typography>
            <Button
              size="small"
              onClick={() => setFoldOpen(!foldOpen)}
              aria-expanded={foldOpen}
              startIcon={foldOpen ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}
              sx={{ minHeight: { xs: 40, sm: 0 } }}
            >
              {foldOpen ? HIDE_FOLD : SHOW_FOLD}
            </Button>
          </Stack>
          <Collapse in={foldOpen}>
            <Groups {...shared} part="fold" />
          </Collapse>
        </>
      )}
    </>
  );
  return (
    <Box component="section" data-lane={lane} sx={{ mt: 3 }}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
        <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700 }}>
          {title}
        </Typography>
        <Typography variant="subtitle1" component="span" sx={{ color: 'text.secondary' }}>
          {full(total)}
        </Typography>
      </Stack>
      {intro}
      {caption ? (
        <>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: '76ch' }}>
            {caption}
          </Typography>
          <Button
            size="small"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            startIcon={open ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}
            sx={{ mt: 1, ml: { sm: -1.25 }, width: { xs: '100%', sm: 'auto' }, minHeight: { xs: 44, sm: 0 }, justifyContent: { xs: 'flex-start', sm: 'center' },
              border: { xs: '1px solid', sm: 0 }, borderColor: { xs: 'divider' } }}
          >
            {open ? SHOW_LESS : showAll(total)}
          </Button>
          <Collapse in={open}>{body}</Collapse>
        </>
      ) : (
        body
      )}
    </Box>
  );
}

ErrorsLane.propTypes = {
  badge: PropTypes.bool,
  caption: PropTypes.string,
  counts: PropTypes.object,
  folds: PropTypes.bool,
  intro: PropTypes.node,
  issues: PropTypes.array.isRequired,
  lane: PropTypes.string.isRequired,
  more: PropTypes.shape({ load: PropTypes.func.isRequired, state: PropTypes.func.isRequired }),
  refYear: PropTypes.number,
  renderAction: PropTypes.func,
  renderCopy: PropTypes.func,
  statusCounts: PropTypes.object,
  title: PropTypes.string.isRequired,
  total: PropTypes.number,
};
