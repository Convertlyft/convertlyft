import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import { actionsFor } from '../internals/actions';
import { healthVerdict, startPageIndex } from '../internals/healthReport';
import { compareNote, healthEmpty } from '../internals/healthPage';
import { SEVERITIES } from '../internals/severity';
import HealthPages from './HealthPages';
import HealthTiles from './HealthTiles';
import WhatToFixPanel from './WhatToFixPanel';
import AnswerBanner from '../blocks/AnswerBanner';

/**
 * SITE HEALTH, REDESIGNED (app audit 2026-09-30, 03-fix/health). One job: is
 * the site fast enough for the typical visitor, and which page to fix first,
 * and why. In this order:
 *   B. What to fix first — the one verdict, then the page to start with (its
 *      poor loads, its visits, the measure that crossed the line most often)
 *      and "Add a to-do", then any measure past Google's lines.
 *   C. How fast for the typical visitor — five tiles (HealthTiles).
 *   D. Pages with poor loads — ranked, the page to start with open (HealthPages).
 *   E. A one-line pointer to Errors: files that did not load and code that
 *      broke are the Errors room's (binding Q13, one room owns everything
 *      broken), so the Failing resources and JS exceptions cards left this page.
 * Nothing measured: B alone, with an honest sentence and the way to Install.
 *
 * The verdict and the items come from ONE generator (internals/healthReport.js),
 * so they cannot disagree — PR #360's fix, kept.
 */

function Verdict({ verdict }) {
  const [first, ...rest] = verdict.lines;
  return (
    <Box sx={{ display: 'flex', gap: 1.25 }}>
      {verdict.tone && (
        <Box aria-hidden="true" sx={{ flex: 'none', width: 8, height: 8, mt: 1, borderRadius: '50%', bgcolor: SEVERITIES[verdict.tone].ink }} />
      )}
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body1" sx={{ fontWeight: 600 }}>{first}</Typography>
        {rest.map((line) => (
          <Typography key={line} variant="body2" sx={{ mt: 0.25, color: 'text.secondary' }}>{line}</Typography>
        ))}
      </Box>
    </Box>
  );
}
Verdict.propTypes = { verdict: PropTypes.shape({ lines: PropTypes.array.isRequired, tone: PropTypes.string }).isRequired };

function Nothing({ empty, onNavigate }) {
  return (
    <Box>
      <Typography variant="body1" sx={{ fontWeight: 600 }}>{empty.lead}</Typography>
      <Typography variant="body2" sx={{ mt: 0.5, maxWidth: '72ch', color: 'text.secondary' }}>{empty.text}</Typography>
      {onNavigate && (
        <Button
          variant="outlined"
          size="small"
          onClick={() => onNavigate(empty.action.page)}
          sx={{ mt: 1.75, width: { xs: '100%', sm: 'auto' }, minHeight: { xs: 44, sm: 0 } }}
        >
          {empty.action.label}
        </Button>
      )}
    </Box>
  );
}
Nothing.propTypes = { empty: PropTypes.object.isRequired, onNavigate: PropTypes.func };

function ErrorsPointer({ onNavigate }) {
  return (
    <Card
      variant="outlined"
      sx={{
        display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' },
        justifyContent: 'space-between', gap: 2, p: { xs: '14px 16px 16px', sm: '14px 16px 14px 20px' },
      }}
    >
      <Typography variant="body2" sx={{ maxWidth: '90ch' }}>
        Files that didn’t load and code that broke are in Errors, sorted by whose code they are, with noise from
        browsers, extensions and blocked requests set aside.
      </Typography>
      {onNavigate && (
        <Button variant="outlined" size="small" onClick={() => onNavigate('errors')} sx={{ flexShrink: 0, minHeight: { xs: 44, sm: 0 } }}>
          Open Errors
        </Button>
      )}
    </Card>
  );
}
ErrorsPointer.propTypes = { onNavigate: PropTypes.func };

/** The visible copy of a page row (the table at 1440, the list at 390), scrolled to and focused. */
function scrollToRow(index) {
  if (typeof document === 'undefined') return;
  const row = [...document.querySelectorAll(`[data-health-row="${index}"]`)].find((el) => el.offsetParent !== null);
  if (!row) return;
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  row.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
  (row.querySelector('button') ?? row).focus({ preventScroll: true });
}

export default function HealthSection({
  data,
  prior = null,
  priorLabel = null,
  priorFailed = false,
  priorLoaded = false,
  onNavigate,
  ws = null,
  added = [],
  onAddTodo = null,
  from = null,
  to = null,
  everSessions = null,
  focusPath = null,
}) {
  // CVL-388 name-the-fix: a slow-page to-do's Show me opens this room on its page — that row open and in view.
  const focusIndex = focusPath ? (data?.slowPages ?? []).findIndex((p) => p.path === focusPath) : -1;
  const start = focusIndex >= 0 ? focusIndex : startPageIndex(data);
  const startPath = start >= 0 ? data.slowPages[start].path : null;
  React.useEffect(() => {
    if (focusIndex >= 0) requestAnimationFrame(() => scrollToRow(focusIndex));
  }, [data, focusIndex]);
  // One row open at a time; the page to start with is open on load, and again
  // whenever a new read lands (a range change is a new answer).
  const [opened, setOpened] = React.useState(null);
  const openPath = opened && opened.data === data ? opened.path : startPath;
  const toggle = (path) => setOpened({ data, path: openPath === path ? null : path });

  // Nothing measured: one honest card, no tiles, no green (PR #332's rule).
  const empty = healthEmpty(data, everSessions, { from, to });
  if (empty) {
    return <WhatToFixPanel items={[]} verdict={<Nothing empty={empty} onNavigate={onNavigate} />} />;
  }

  const verdict = healthVerdict(data, { from, to });
  const items = actionsFor('health', data);
  const pageItem = items.find((i) => i.page) ?? null;
  const see = (item) => {
    setOpened({ data, path: item.page });
    const index = (data.slowPages ?? []).findIndex((p) => p.path === item.page);
    requestAnimationFrame(() => scrollToRow(index));
  };
  const task = pageItem
    ? { item: pageItem, tracked: added.includes(pageItem.id), ws, onAdd: onAddTodo }
    : null;
  return (
    <Box sx={{ display: 'grid', gap: 2, minWidth: 0 }}>
      {/* S7-2 (Look C layer 1): the verdict's first line is the room's answer; the panel keeps the rest. */}
      <AnswerBanner>{verdict.lines[0]}</AnswerBanner>
      <WhatToFixPanel items={items} added={added} ws={ws} onAdd={onAddTodo} verdict={verdict.lines.length > 1 ? <Verdict verdict={{ ...verdict, lines: verdict.lines.slice(1) }} /> : null} onSee={see} />
      <HealthTiles
        data={data}
        prior={prior}
        priorLabel={priorLabel}
        note={compareNote({ priorLabel, priorFailed, prior, priorLoaded })}
      />
      <HealthPages data={data} from={from} to={to} openPath={openPath} onToggle={toggle} onNavigate={onNavigate} task={task} />
      <ErrorsPointer onNavigate={onNavigate} />
    </Box>
  );
}

HealthSection.propTypes = {
  // Ids of the items added to What to do on this visit.
  added: PropTypes.arrayOf(PropTypes.string),
  data: PropTypes.object.isRequired,
  // The workspace's all-time visit count from the roster (null while unknown).
  everSessions: PropTypes.number,
  // The report window, YYYY-MM-DD: the caption's dates and the iPhone-as-tablet weeks.
  from: PropTypes.string,
  onAddTodo: PropTypes.func,
  onNavigate: PropTypes.func,
  prior: PropTypes.object,
  // The prior window's read failed, or answered with nothing measured.
  priorFailed: PropTypes.bool,
  priorLabel: PropTypes.string,
  priorLoaded: PropTypes.bool,
  to: PropTypes.string,
  ws: PropTypes.string,
};
