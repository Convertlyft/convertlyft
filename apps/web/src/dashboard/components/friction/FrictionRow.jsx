import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import { MONO } from '../Copyable';
import {
  KIND_NAME,
  countsCaption,
  countryLabel,
  deadDetail,
  deviceName,
  heatmapHref,
  notRecordedTip,
  rageDetail,
  recordedLine,
  replayHref,
  shortPath,
  splitLine,
  visitsHit,
  watchLabel,
  watchTarget,
  whatClicked,
} from '../../internals/frictionPage';
import { VISITS_LABEL, visitsHref } from '../../internals/replay-inbox';

/**
 * One page of the Friction list (app audit 2026-09-30, C3 and D). A table row at a
 * desk — Page | What was clicked | Visits hit | Watch — and a block at 390, where
 * the same cells stack and the page never scrolls sideways. Watch opens the most
 * recent recorded visit at the moment (?at=), and only a recorded one (PR #362).
 */

const cap = { color: 'text.secondary', display: 'block' };
const stop = (e) => e.stopPropagation();
// The whole path: two lines at most at 390, breaking anywhere; read-only for a screen reader at a desk.
const FULL_PATH = {
  display: { xs: '-webkit-box', md: 'block' },
  WebkitLineClamp: { xs: 2, md: 'none' },
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  overflowWrap: 'anywhere',
  position: { xs: 'static', md: 'absolute' },
  width: { md: '1px' },
  height: { md: '1px' },
  clip: { md: 'rect(0 0 0 0)' },
  whiteSpace: { md: 'nowrap' },
};

function Selector({ sig, onCopy }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, mt: 0.25 }}>
      <Box component="code" title={sig} sx={{ ...MONO, color: 'text.secondary', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
        {sig}
      </Box>
      <IconButton
        size="small"
        aria-label={`Copy ${sig}`}
        title="Copy"
        onClick={(e) => {
          stop(e);
          onCopy(sig);
        }}
        sx={{ width: 28, height: 28, flexShrink: 0, border: 0 }}
      >
        <ContentCopyRoundedIcon sx={{ fontSize: 14 }} />
      </IconButton>
    </Box>
  );
}

Selector.propTypes = { onCopy: PropTypes.func.isRequired, sig: PropTypes.string.isRequired };

function What({ page, kind, onCopy }) {
  const w = whatClicked(page, kind);
  if (w.blank) return null;
  if (w.limit) {
    return (
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {w.limit}
      </Typography>
    );
  }
  return (
    <>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        <span title={w.title ?? undefined}>{w.label}</span>
        {w.of && (
          <Box component="span" sx={{ color: 'text.secondary' }}>
            {w.of}
          </Box>
        )}
      </Typography>
      {w.selector && <Selector sig={w.selector} onCopy={onCopy} />}
      {/* At 390 the control line moves into the open row (D1). */}
      {w.control && (
        <Typography variant="caption" sx={{ ...cap, display: { xs: 'none', md: 'block' }, mt: 0.25 }}>
          {w.control}
        </Typography>
      )}
    </>
  );
}

What.propTypes = { kind: PropTypes.string, onCopy: PropTypes.func.isRequired, page: PropTypes.object.isRequired };

function Action({ ws, page, kind, open, onToggle, panelId }) {
  const target = watchTarget(page, kind);
  return (
    // CVL-614 #1: below 1200px the column is 140px, so the buttons wrap inside it instead of spilling left.
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: { xs: 'space-between', md: 'flex-end' }, flexWrap: { md: 'wrap', lg: 'nowrap' }, gap: 0.5 }}>
      {target ? (
        <>
        <Button
          component="a"
          href={replayHref(ws, target.session, target.at)}
          size="small"
          variant="outlined"
          startIcon={<PlayArrowRoundedIcon />}
          aria-label={watchLabel(page.path, target.at)}
          onClick={stop}
          sx={{ flexShrink: 0 }}
        >
          Watch
        </Button>
        {/* E10: every recorded visit with this kind of click on this page, each opened at the click. */}
        <Button
          component="a"
          href={visitsHref(ws, { path: page.path, event: target.at, at: target.at })}
          size="small"
          aria-label={`${VISITS_LABEL}: ${page.path}`}
          onClick={stop}
          sx={{ flexShrink: 0 }}
        >
          All like this
        </Button>
        </>
      ) : (
        <Tooltip title={notRecordedTip(page)}>
          <Box component="span" tabIndex={0} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: 'text.secondary', typography: 'caption', whiteSpace: 'nowrap' }}>
            Not recorded
            <InfoOutlinedIcon sx={{ fontSize: 16 }} aria-hidden="true" />
          </Box>
        </Tooltip>
      )}
      <IconButton
        size="small"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Show details for ${page.path}`}
        onClick={(e) => {
          stop(e);
          onToggle();
        }}
        sx={{ border: 0, flexShrink: 0 }}
      >
        <ExpandMoreRoundedIcon sx={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 150ms' }} />
      </IconButton>
    </Box>
  );
}

Action.propTypes = {
  kind: PropTypes.string,
  onToggle: PropTypes.func.isRequired,
  open: PropTypes.bool,
  page: PropTypes.object.isRequired,
  panelId: PropTypes.string.isRequired,
  ws: PropTypes.string,
};

function Segments({ segs }) {
  return segs.map((s, i) =>
    'code' in s ? (
      <Box key={i} component="code" sx={{ ...MONO, overflowWrap: 'anywhere' }}>
        {s.code}
      </Box>
    ) : (
      <React.Fragment key={i}>{s.t}</React.Fragment>
    ),
  );
}

function VisitLinks({ ws, line, at }) {
  return (
    <Box component="span" sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5 }}>
      <span>{line.text}</span>
      {line.samples.map((session, i) => (
        <Button
          key={session}
          component="a"
          href={replayHref(ws, session, at)}
          size="small"
          startIcon={<PlayArrowRoundedIcon />}
          sx={{ minHeight: 32, px: 0.75 }}
        >
          Visit {i + 1}
        </Button>
      ))}
    </Box>
  );
}

VisitLinks.propTypes = { at: PropTypes.string.isRequired, line: PropTypes.object.isRequired, ws: PropTypes.string };

function OpenPanel({ ws, page, id }) {
  const items = [];
  const dead = deadDetail(page.dead);
  if (dead) items.push([KIND_NAME.dead_click, <Segments key="d" segs={dead} />]);
  const rage = rageDetail(page.rage);
  if (rage) items.push([KIND_NAME.rageclick, rage]);
  const devices = splitLine(page.devices, deviceName);
  if (devices) items.push(['Visits by device', devices]);
  const countries = splitLine(page.countries, countryLabel);
  if (countries) items.push(['Visits by country', countries]);
  const both = page.dead && page.rage;
  const watch = [
    ['dead_click', recordedLine(page.dead)],
    ['rageclick', recordedLine(page.rage)],
  ].filter(([, l]) => l);
  items.push([
    'Watch a visit',
    watch.map(([k, l]) => (
      <Box key={k} sx={{ display: 'block' }}>
        {both && <span>{KIND_NAME[k]}: </span>}
        <VisitLinks ws={ws} line={l} at={k} />
      </Box>
    )),
  ]);
  return (
    <Box id={id} sx={{ bgcolor: 'action.hover', px: { xs: 2, md: 2.5 }, py: 2 }}>
      <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', md: '180px 1fr' }, columnGap: 2, rowGap: { xs: 0.25, md: 1 }, typography: 'body2' }}>
        {items.map(([dt, dd]) => (
          <React.Fragment key={dt}>
            <Box component="dt" sx={{ color: 'text.secondary', mt: { xs: 1, md: 0 } }}>
              {dt}
            </Box>
            <Box component="dd" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }}>
              {dd}
            </Box>
          </React.Fragment>
        ))}
      </Box>
      <Link href={heatmapHref(ws, page.path)} variant="body2" sx={{ display: 'inline-block', mt: 1.5 }}>
        See where pointers moved on this page →
      </Link>
    </Box>
  );
}

OpenPanel.propTypes = { id: PropTypes.string.isRequired, page: PropTypes.object.isRequired, ws: PropTypes.string };

export default function FrictionRow({ ws, page, kind, siblings, open, onToggle, onCopy, index }) {
  const panelId = `friction-open-${index}`;
  const v = visitsHit(page);
  const td = { p: 0, border: 0, verticalAlign: 'top', minWidth: 0 };
  return (
    <>
      <Box
        component="tr"
        onClick={onToggle}
        sx={{
          cursor: 'pointer',
          borderTop: 1,
          borderColor: 'divider',
          '&:hover': { bgcolor: open ? undefined : 'action.hover' },
          display: { xs: 'grid', md: 'table-row' },
          gridTemplateColumns: '1fr auto',
          gridTemplateAreas: '"page visits" "what what" "act act"',
          columnGap: 1.5,
          rowGap: 0.75,
          px: { xs: 2, md: 0 },
          py: { xs: 1.5, md: 0 },
          '& > td': { py: { md: 1.5 } },
        }}
      >
        <Box component="td" sx={{ ...td, gridArea: 'page', pl: { md: 2.5 }, pr: { md: 2 } }}>
          <Typography variant="body2" title={page.path} sx={{ fontWeight: 600, position: 'relative' }}>
            {/* A desk gets one line, cut in the middle; a reader always gets the whole path. */}
            <Box component="span" aria-hidden="true" sx={{ display: { xs: 'none', md: 'block' }, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {shortPath(page.path, siblings)}
            </Box>
            <Box component="span" sx={{ ...FULL_PATH }}>
              {page.path}
            </Box>
          </Typography>
          <Typography variant="caption" sx={{ ...cap, mt: 0.25 }}>
            {countsCaption(page)}
          </Typography>
        </Box>
        <Box component="td" sx={{ ...td, gridArea: 'what', pr: { md: 2 } }}>
          <What page={page} kind={kind} onCopy={onCopy} />
        </Box>
        <Box component="td" sx={{ ...td, gridArea: 'visits', textAlign: 'right', pr: { md: 1.5 }, whiteSpace: 'nowrap' }}>
          <Typography component="span" sx={{ fontWeight: 600, typography: { xs: 'body2', md: 'body1' }, display: { xs: 'inline', md: 'block' } }}>
            {v.n}
          </Typography>
          <Typography component="span" variant="caption" sx={{ color: 'text.secondary', display: { xs: 'inline', md: 'block' }, ml: { xs: 0.5, md: 0 } }}>
            {v.unit}
          </Typography>
        </Box>
        <Box component="td" sx={{ ...td, gridArea: 'act', pr: { md: 1.5 } }}>
          <Action ws={ws} page={page} kind={kind} open={open} onToggle={onToggle} panelId={panelId} />
        </Box>
      </Box>
      {open && (
        <Box component="tr" sx={{ display: { xs: 'block', md: 'table-row' } }}>
          <Box component="td" colSpan={4} sx={{ p: 0, border: 0, display: { xs: 'block', md: 'table-cell' } }}>
            <OpenPanel ws={ws} page={page} id={panelId} />
          </Box>
        </Box>
      )}
    </>
  );
}

FrictionRow.propTypes = {
  index: PropTypes.number.isRequired,
  kind: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  onToggle: PropTypes.func.isRequired,
  open: PropTypes.bool,
  page: PropTypes.object.isRequired,
  siblings: PropTypes.arrayOf(PropTypes.string),
  ws: PropTypes.string,
};
