import { errorPlace } from '../../../../../../packages/db/src/error-name';
import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import TrendingUpRoundedIcon from '@mui/icons-material/TrendingUpRounded';
import ReplayRoundedIcon from '@mui/icons-material/ReplayRounded';
import FiberNewRoundedIcon from '@mui/icons-material/FiberNewRounded';
import LoopRoundedIcon from '@mui/icons-material/LoopRounded';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import HourglassEmptyRoundedIcon from '@mui/icons-material/HourglassEmptyRounded';
import HourglassTopRoundedIcon from '@mui/icons-material/HourglassTopRounded';
import { SEVERITIES } from '../../internals/severity';
import { ESTIMATE_LABEL, KIND_LABEL, NO_TITLE, countLine, full } from '../../internals/errorsCopy';
import { ESTIMATE_TIP, appRowLine, rowMeta, serverRowLine } from '../../internals/errorsList';

// One issue of the Errors room, and a status heading (Task 18; spec §9.1; redesigned from the app audit
// 2026-09-30, 03-fix/errors). Every count here is the payload's: the row's own in its kind's unit, the
// heading's from the payload's counts over every issue in the window (Ruling R7), never the listed rows.
//
// THE ROW (brief.json "row anatomy"): left, the kind, the title as a link to the error's page and the
// culprit; right, the count in its unit over who it reached, who stayed and when it was last seen; then
// the row's action (Copy write-up). At phone width the columns stack and the action is the last line.

const STATUS_ICON = {
  escalating: TrendingUpRoundedIcon,
  regressed: ReplayRoundedIcon,
  new: FiberNewRoundedIcon,
  ongoing: LoopRoundedIcon,
  quiet: HourglassEmptyRoundedIcon,
  fix_claimed: HourglassTopRoundedIcon,
  went_quiet: CheckCircleRoundedIcon,
  confirmed_fixed: CheckCircleRoundedIcon,
};

/** The id of a row's title, which the row's own buttons name with `aria-describedby`. */
export const titleIdOf = (fingerprint) => `issue-title-${String(fingerprint).replace(/[^A-Za-z0-9_-]/g, '_')}`;

/** One error's page (Task 19): `{ href(fingerprint), open(fingerprint) }`. ErrorsGrid provides it, so
 *  every lane's rows link; without it a title is plain text. A plain click opens it in place (keeping
 *  the range); a new tab follows the href. */
export const OpenIssue = React.createContext(null);
const plainClick = (e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** "estimated" stays (§4.4); hover, focus or a tap says what it means (brief.json change 14). */
export function EstimateLabel() {
  return (
    <Tooltip title={ESTIMATE_TIP} describeChild enterTouchDelay={0} leaveTouchDelay={4000}>
      <Box
        component="button"
        type="button"
        data-estimate
        sx={{
          p: 0, border: 0, bgcolor: 'transparent', cursor: 'help', font: 'inherit', fontSize: 12, lineHeight: 1.4,
          color: 'text.secondary', textDecoration: 'underline dotted', textUnderlineOffset: '3px',
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.light', outlineOffset: '2px' },
        }}
      >
        {ESTIMATE_LABEL}
      </Box>
    </Tooltip>
  );
}

/** The title, as a link to the error's page when the room provides one. */
export function IssueTitle({ it, sx }) {
  const open = React.useContext(OpenIssue);
  const title = it.title || NO_TITLE;
  return (
    <Typography id={titleIdOf(it.fingerprint)} variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere', ...sx }}>
      {open ? (
        <Link
          href={open.href(it.fingerprint)}
          data-open-issue={it.fingerprint}
          data-kbd-item="" // L9: j / k move through the list's titles; Enter opens the error
          onClick={(e) => {
            if (!plainClick(e)) return;
            e.preventDefault();
            open.open(it.fingerprint);
          }}
          sx={{ overflowWrap: 'anywhere' }}
        >
          {title}
        </Link>
      ) : (
        title
      )}
    </Typography>
  );
}
IssueTitle.propTypes = { it: PropTypes.object.isRequired, sx: PropTypes.object };


/** Line 3: the culprit in mono, or — for a failed request on the owner's own server — what that means. */
export function IssueThird({ it }) {
  const server = serverRowLine(it);
  if (server) return <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.25 }}>{server}</Typography>;
  // QA-046 (CVL-388 S20-3): with no file to name, the page it happened on most is what tells two same-worded
  // reports apart (one may be the site's, the other the platform's checkout).
  if (!it.culprit) {
    // CVL-516 Fix 4: a script on a "Tell the app maker" row names the app to tell, above where it happened most.
    const app = appRowLine(it);
    return app || it.page ? (
      <>
        {app && <Typography variant="caption" data-app sx={{ color: 'text.secondary', display: 'block', mt: 0.25 }}>{app}</Typography>}
        {it.page && (
          <Typography variant="caption" data-page sx={{ color: 'text.secondary', display: 'block', mt: 0.25, overflowWrap: 'anywhere' }}>
            {`Mostly ${errorPlace({ page: it.page })}`}
          </Typography>
        )}
      </>
    ) : null;
  }
  return (
    <Typography variant="caption" data-culprit sx={{ color: 'text.secondary', fontFamily: 'monospace', overflowWrap: 'anywhere', display: 'block', mt: 0.25 }}>
      {it.culprit}
    </Typography>
  );
}
IssueThird.propTypes = { it: PropTypes.object.isRequired };

/** The meta caption: "7 people · 1 stayed · last seen Oct 4", each part kept whole. */
export function RowMeta({ it, refYear }) {
  return (
    <Typography variant="caption" component="span" sx={{ color: 'text.secondary', display: 'block' }}>
      {rowMeta(it, refYear).map((p, i) => (
        <Box component="span" key={p.text} title={p.title} sx={{ whiteSpace: { sm: 'nowrap' } }}>
          {i > 0 ? ' · ' : ''}
          {p.text}
        </Box>
      ))}
    </Typography>
  );
}
RowMeta.propTypes = { it: PropTypes.object.isRequired, refYear: PropTypes.number };

/** One issue: what kind of thing broke, what it said, how often in its own unit, and who it hit. */
export function IssueRow({ it, action, refYear, children }) {
  return (
    <Box
      component="li"
      data-issue={it.fingerprint}
      sx={{
        position: 'relative', listStyle: 'none', py: 1.5, minHeight: 48, borderTop: '1px solid', borderColor: 'divider',
        display: 'grid', columnGap: 2,
        // Owner bug 2026-10-20: "Copy for your developer" is wider than a fixed 150px column and sat on the stats line.
        // The action takes its own width and the stats column gives way (its parts wrap whole), never the other way.
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: action ? 'minmax(0, 1fr) minmax(0, 220px) max-content' : 'minmax(0, 1fr) minmax(0, 220px)' },
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', mb: 0.5, flexWrap: 'wrap' }}>
          <Chip size="small" variant="outlined" label={KIND_LABEL[it.kind] ?? KIND_LABEL.exception} />
          {it.ownerSource === 'estimate' && <EstimateLabel />}
        </Stack>
        <IssueTitle it={it} />
        <IssueThird it={it} />
      </Box>
      <Box sx={{ textAlign: { xs: 'left', sm: 'right' }, mt: { xs: 0.75, sm: 0 } }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {countLine(it.kind, it.count)}
        </Typography>
        <RowMeta it={it} refYear={refYear} />
      </Box>
      {action ? (
        // On a phone the action is its own line under the figures; pinned top right it covered the title.
        <Box sx={{ display: 'flex', justifyContent: { xs: 'flex-start', sm: 'flex-end' }, alignItems: 'flex-start', mt: { xs: 1, sm: 0 } }}>
          {action}
        </Box>
      ) : null}
      {children ? <Box sx={{ gridColumn: '1 / -1', mt: 1.25 }}>{children}</Box> : null}
    </Box>
  );
}
IssueRow.propTypes = {
  action: PropTypes.node,
  children: PropTypes.node,
  it: PropTypes.object.isRequired,
  refYear: PropTypes.number,
};

/**
 * A status heading: icon + word + count + why (§7.1), never a colour on its own. In a lane's fold the
 * icon is neutral — the fold is not a warning (brief.json DARK) — and its marker is `data-fold-status`.
 */
export function StatusHeading({ status, fold = false, suffix = '' }) {
  const Icon = STATUS_ICON[status.key];
  return (
    <Stack
      direction="row"
      {...{ [fold ? 'data-fold-status' : 'data-status']: status.key }}
      spacing={1}
      useFlexGap
      sx={{ alignItems: 'center', pt: 1.5, pb: 0.5, flexWrap: 'wrap', columnGap: 1, rowGap: 0.5 }}
    >
      <Icon fontSize="small" aria-hidden="true" sx={{ color: fold ? 'text.secondary' : SEVERITIES[status.severity].ink }} />
      <Typography variant="subtitle2" component="span">
        {status.word}
      </Typography>
      <Typography variant="subtitle2" component="span" sx={{ color: 'text.secondary' }}>
        {full(status.n)}
      </Typography>
      <Typography variant="caption" component="span" sx={{ color: 'text.secondary' }}>
        {status.why}
        {suffix}
      </Typography>
    </Stack>
  );
}
StatusHeading.propTypes = {
  fold: PropTypes.bool,
  status: PropTypes.object.isRequired,
  suffix: PropTypes.string,
};
