import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import ListSubheader from '@mui/material/ListSubheader';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { IssueThird, IssueTitle, EstimateLabel } from './IssueList';
import {
  ANSWERS,
  BRING_BACK,
  BRING_BACK_AS,
  KIND_LABEL,
  LANES,
  NO_RIGHT_TO_ANSWER,
  PILE_EMPTY,
  PILE_INTRO,
  PILE_REASONS,
  broughtBackTo,
  countLine,
  full,
  peopleLine,
  visitShare,
} from '../../internals/errorsCopy';
import { MORE_FAILED, shortDay, showAll, showMore, showingOf } from '../../internals/errorsList';

// The set-aside pile (Task 18; spec §9.3, §4.1): HEY Screener's reversible column, grouped by why each
// error is here — the classifier's three reasons, then the owner's own rule or press. Every item the
// owner's answer can move can be brought back; nothing is deleted. Which issues are in the pile is the
// payload's `lane`, never re-derived here; this file only decides which GROUP an item sits under, and
// what bringing it back takes.
//
// THE SET ASIDE TAB (Errors list redesign, brief.json change 5). It was an inline pile 9,444 px tall above
// Your code; it is now the room's second tab: the dated rollout note, then each reason with its first 5
// rows and "Show all", the rest a page at a time. "Bring it back" sits on the row's title line. Convertlyft's
// own code has none (change 13): every answer it would offer is wrong, so the group says so instead.
//
// BRINGING BACK TAKES ONE OF TWO WRITES, because an issue is set aside one of two ways:
//   - the OWNER set it aside (status `ignored`, by a rule or a press) → POST /connect/errors/bring-back
//     recomputes its status (Task 8);
//   - the CLASSIFIER did (owner ours / browser / network) → bring-back cannot move it, the owner has
//     to say whose code it is: POST /connect/errors/answer, which also records that answer as ground
//     truth against the classifier's prediction (§4.6). Both, if both apply.

/** The classifier's set-aside owners: bringing one back needs the owner's answer (shared with the issue page). */
export const CLASSIFIER_REASONS = new Set(['ours', 'browser', 'network']);
const FIRST_ROWS = 5;

/** Which group an issue in the pile sits under. */
export function pileReason(issue) {
  if (CLASSIFIER_REASONS.has(issue.owner)) return issue.owner;
  return issue.substatus === 'by_rule' ? 'by_rule' : 'by_you';
}

/** The writes "Bring it back" sends for this issue, in order. `owner` is the owner's answer, when one is needed. */
export function bringBackRequests(ws, issue, owner) {
  const calls = [];
  if (CLASSIFIER_REASONS.has(issue.owner)) {
    calls.push({ path: '/connect/errors/answer', body: { ws, fingerprint: issue.fingerprint, owner } });
  }
  if (issue.status === 'ignored') {
    calls.push({ path: '/connect/errors/bring-back', body: { ws, fingerprint: issue.fingerprint } });
  }
  return calls;
}

/** The lane an issue lands in once brought back: the owner's answer, else the owner it already has. */
export const laneAfter = (issue, owner) => owner ?? issue.owner;

/** "Bring it back" — the pile's and the issue page's (Task 19). `variant` is the button's weight there. */
export function BringBack({ issue, onBringBack, variant = 'outlined', disabled = false, describedBy, sx }) {
  const [anchor, setAnchor] = React.useState(null);
  const menuId = React.useId();
  if (!CLASSIFIER_REASONS.has(issue.owner)) {
    return (
      <Button size="small" variant={variant} disabled={disabled} aria-describedby={describedBy} onClick={() => onBringBack(issue, null)} sx={sx}>
        {BRING_BACK}
      </Button>
    );
  }
  return (
    <>
      <Button
        size="small"
        variant={variant}
        disabled={disabled}
        aria-describedby={describedBy}
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        aria-controls={menuId}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={sx}
      >
        {BRING_BACK}
      </Button>
      <Menu id={menuId} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        <ListSubheader sx={{ lineHeight: '32px' }}>{BRING_BACK_AS}</ListSubheader>
        {ANSWERS.map((owner) => (
          <MenuItem
            key={owner}
            onClick={() => {
              setAnchor(null);
              onBringBack(issue, owner);
            }}
          >
            {LANES[owner]}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
BringBack.propTypes = {
  describedBy: PropTypes.string,
  disabled: PropTypes.bool,
  issue: PropTypes.object.isRequired,
  onBringBack: PropTypes.func.isRequired,
  sx: PropTypes.object,
  variant: PropTypes.oneOf(['outlined', 'contained', 'text']),
};

/** One set-aside error: kind, title and "Bring it back" on one line, then one meta caption. */
function PileRow({ it, visits, back, mayAct, onBringBack, refYear }) {
  const canMove = mayAct && it.owner !== 'ours' && back?.kind !== 'back';
  const meta = [countLine(it.kind, it.count), Number.isInteger(it.people) ? peopleLine(it.people) : null,
    it.lastSeen ? `last seen ${shortDay(it.lastSeen, refYear)}` : null].filter(Boolean).join(' · ');
  return (
    <Box
      component="li"
      data-issue={it.fingerprint}
      sx={{ listStyle: 'none', py: 1.25, borderTop: '1px solid', borderColor: 'divider', display: 'flex',
        flexDirection: { xs: 'column', sm: 'row' }, alignItems: 'flex-start', columnGap: 2 }}
    >
      <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: 1, rowGap: 0.5, flexWrap: 'wrap' }}>
          <Chip size="small" variant="outlined" label={KIND_LABEL[it.kind] ?? KIND_LABEL.exception} />
          {it.ownerSource === 'estimate' && <EstimateLabel />}
          <IssueTitle it={it} sx={{ flex: '1 1 16rem', minWidth: 0 }} />
        </Stack>
        <IssueThird it={it} />
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{meta}</Typography>
        {it.ownerReason === 'old_browser' && (
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
            {visitShare(it.sessions, visits)}
          </Typography>
        )}
        {back?.kind === 'back' && (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{broughtBackTo(back.lane)}</Typography>
        )}
      </Box>
      {canMove && (
        <Box sx={{ flex: 'none', mt: { xs: 0.5, sm: -0.5 }, ml: { xs: -1.25, sm: 0 } }}>
          <BringBack issue={it} variant="text" onBringBack={onBringBack} sx={{ minHeight: { xs: 40, sm: 0 } }} />
        </Box>
      )}
    </Box>
  );
}
PileRow.propTypes = {
  back: PropTypes.object,
  it: PropTypes.object.isRequired,
  mayAct: PropTypes.bool,
  onBringBack: PropTypes.func.isRequired,
  refYear: PropTypes.number,
  visits: PropTypes.number,
};

function PileGroup({ g, visits, done, mayAct, onBringBack, more, refYear }) {
  const [open, setOpen] = React.useState(false);
  const shown = open ? g.issues : g.issues.slice(0, FIRST_ROWS);
  const lastPos = g.issues.reduce((m, it) => Math.max(m, it.pos ?? 0), 0);
  const state = more?.state('setAside', g.key);
  return (
    <Box data-reason={g.key} sx={{ mt: 3 }}>
      <Stack direction="row" useFlexGap sx={{ alignItems: 'baseline', columnGap: 1, rowGap: 0.25, flexWrap: 'wrap', pb: 0.75 }}>
        <Typography component="h4" variant="subtitle2">{g.label}</Typography>
        <Typography variant="subtitle2" component="span" sx={{ color: 'text.secondary' }}>{full(g.n)}</Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>{g.why}</Typography>
      </Stack>
      {shown.length > 0 && (
        <Box component="ul" sx={{ p: 0, m: 0 }}>
          {shown.map((it) => (
            <PileRow key={it.fingerprint} it={it} visits={visits} back={done[it.fingerprint]} mayAct={mayAct} onBringBack={onBringBack} refYear={refYear} />
          ))}
        </Box>
      )}
      {g.issues.length > FIRST_ROWS && (
        <Button
          size="small"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          startIcon={open ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}
          sx={{ mt: 0.5, ml: { sm: -1.25 }, minHeight: { xs: 44, sm: 0 } }}
        >
          {open ? 'Show fewer' : (g.issues.length >= g.n ? showAll(g.n) : 'Show more')}
        </Button>
      )}
      {(open || g.issues.length <= FIRST_ROWS) && g.issues.length < g.n && (
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: 1, flexWrap: 'wrap', py: 1 }}>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{showingOf(g.issues.length, g.n)}</Typography>
          {more && (
            <Button size="small" disabled={state === 'busy'} onClick={() => more.load('setAside', g.key, Math.ceil(lastPos / 25) * 25)}>
              {showMore(Math.min(25, g.n - g.issues.length))}
            </Button>
          )}
          {state === 'failed' && <Typography variant="caption" role="status" sx={{ color: 'text.secondary' }}>{MORE_FAILED}</Typography>}
        </Stack>
      )}
    </Box>
  );
}
PileGroup.propTypes = {
  done: PropTypes.object.isRequired,
  g: PropTypes.object.isRequired,
  mayAct: PropTypes.bool,
  more: PropTypes.object,
  onBringBack: PropTypes.func.isRequired,
  refYear: PropTypes.number,
  visits: PropTypes.number,
};

/**
 * `total` is the payload's set-aside lane and `reasons` its `setAsideReasons`, both over every issue in
 * the window (Task 18 fix round 1); the payload lists the first page of each reason (errors-sql.mjs), and
 * `more` reads the next. "Nothing is set aside" is said only when the lane itself is zero. `focusRef` lets
 * the room move focus here when "See what changed" opens the tab; `note` is the dated rollout note.
 */
export default function SetAsidePile({
  issues, total, reasons, visits, done, mayAct, rightsKnown, onBringBack, focusRef = null, note = null, more = null, refYear = undefined,
}) {
  const groups = PILE_REASONS.map((r) => {
    const rows = issues.filter((it) => pileReason(it) === r.key).sort((a, b) => (a.pos ?? Infinity) - (b.pos ?? Infinity));
    const n = Number.isInteger(reasons?.[r.count]) ? reasons[r.count] : rows.length;
    return { ...r, issues: rows, n };
  }).filter((g) => g.n > 0 || g.issues.length > 0);
  return (
    <Box component="section" data-pile="set-aside" ref={focusRef} tabIndex={-1} sx={{ outline: 'none', pt: 2 }}>
      <Typography variant="body2" sx={{ color: 'text.secondary', maxWidth: '80ch' }}>
        {PILE_INTRO}
        {!mayAct && rightsKnown ? ` ${NO_RIGHT_TO_ANSWER}` : ''}
      </Typography>
      {note}
      {!total && (
        <Typography variant="body2" sx={{ mt: 2 }}>
          {PILE_EMPTY}
        </Typography>
      )}
      {groups.map((g) => (
        <PileGroup key={g.key} g={g} visits={visits} done={done} mayAct={mayAct} onBringBack={onBringBack} more={more} refYear={refYear} />
      ))}
    </Box>
  );
}

SetAsidePile.propTypes = {
  done: PropTypes.object.isRequired,
  focusRef: PropTypes.object,
  issues: PropTypes.array.isRequired,
  mayAct: PropTypes.bool,
  more: PropTypes.object,
  note: PropTypes.node,
  onBringBack: PropTypes.func.isRequired,
  reasons: PropTypes.object,
  refYear: PropTypes.number,
  rightsKnown: PropTypes.bool,
  total: PropTypes.number,
  visits: PropTypes.number,
};
