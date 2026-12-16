import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import LaunchRoundedIcon from '@mui/icons-material/LaunchRounded';
import { tinted } from '../../internals/severity';
import { countryName, siteStamp, visitAge } from '../../internals/liveFormat';
import { didSummary, visitChips } from '../../internals/liveVisits';
import { asideNote } from '../../internals/liveSteps';
import { LiveDot } from './LiveCards';
import LiveVisitPanel from './LiveVisitPanel';
import { zoneWords } from '../../internals/reportZone';

// The visit rows, two ways: a five-column table from lg up, and below it a
// stacked row per visit (age and country, then the page, then what they did),
// so nothing scrolls sideways on a phone. Either way a row opens in place.

const NEW_ROW = {
  '@keyframes cvlRowIn': { from: { backgroundColor: 'rgba(100, 116, 139, 0.18)' }, to: { backgroundColor: 'transparent' } },
  animation: 'cvlRowIn 2.5s ease-out',
  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
};
const PATH_SX = (t) => ({
  fontFamily: t.typography.fontFamilyMono,
  fontSize: 12.5,
  display: '-webkit-box',
  WebkitLineClamp: 3,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  overflowWrap: 'anywhere',
});

/** "12 min ago", or "● Active 42s ago" for a visit that is here now. Exact time on hover. */
function When({ v, now, dot }) {
  const exact = `${v.here ? 'Last active ' : ''}${siteStamp(v.lastMs)} ${zoneWords()}`;
  if (v.here && dot) {
    return (
      <Box component="span" title={exact} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontWeight: 600 }}>
        <LiveDot />
        Active {visitAge(v.lastMs, now).toLowerCase()}
      </Box>
    );
  }
  return (
    <span title={exact}>{visitAge(v.lastMs, now)}</span>
  );
}

When.propTypes = { dot: PropTypes.bool, now: PropTypes.number.isRequired, v: PropTypes.object.isRequired };

/** What they did, its chips, and a grey note for an error the Errors room set aside. */
function Did({ v }) {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 8px' }}>
      <span>{didSummary(v)}</span>
      {visitChips(v).map((c) => (
        // CVL-580: the chip's words wrap instead of ending in "…".
        <Chip key={c.key} label={c.label} sx={{ ...tinted(c.sev), height: 'auto', minHeight: 24, '& .MuiChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere' } }} />
      ))}
      {v.asideErr && (
        <Box sx={{ flexBasis: '100%', display: 'flex' }}>
          <Chip
            label={asideNote(v.asideErr.why)}
            sx={{ bgcolor: 'transparent', fontWeight: 500, height: 'auto', borderRadius: '10px', '& .MuiChip-label': { whiteSpace: 'normal' } }}
          />
        </Box>
      )}
    </Box>
  );
}

Did.propTypes = { v: PropTypes.object.isRequired };

function Actions({ v, open, onNavigate, onToggle }) {
  return (
    <>
      <IconButton
        size="small"
        title="Open the full visit"
        aria-label="Open the full visit"
        onClick={(e) => {
          e.stopPropagation();
          onNavigate('sessions', { session: v.id });
        }}
        sx={{ border: 0, bgcolor: 'transparent', color: 'text.secondary' }}
      >
        <LaunchRoundedIcon fontSize="small" />
      </IconButton>
      {/* CVL-388 S7-1: the open/closed state lives on this button; a table row may not carry aria-expanded. */}
      <IconButton
        size="small"
        aria-expanded={open}
        aria-label={open ? 'Hide this visit' : 'Show this visit'}
        onClick={(e) => {
          e.stopPropagation();
          onToggle(v.id);
        }}
        sx={{ border: 0, bgcolor: 'transparent', color: 'text.secondary' }}
      >
        <ExpandMoreRoundedIcon sx={{ transition: 'transform 150ms', transform: open ? 'rotate(180deg)' : 'none' }} />
      </IconButton>
    </>
  );
}

Actions.propTypes = { onNavigate: PropTypes.func.isRequired, onToggle: PropTypes.func.isRequired, open: PropTypes.bool, v: PropTypes.object.isRequired };

/** Props every row shares: a click anywhere on the row opens it; the keyboard uses the row's own button. */
const rowProps = (v, onToggle) => ({
  'data-visit': v.id,
  onClick: () => onToggle(v.id),
});

const FOCUS = { cursor: 'pointer', '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.light', outlineOffset: '-2px' } };

function VisitTable({ rows, empty, ...p }) {
  return (
    <Table size="small" sx={{ tableLayout: 'fixed' }}>
      <colgroup>
        <col style={{ width: 152 }} />
        <col />
        <col style={{ width: 248 }} />
        <col style={{ width: 180 }} />
        <col style={{ width: 72 }} />
      </colgroup>
      <TableHead>
        <TableRow>
          <TableCell>When</TableCell>
          <TableCell>Last page</TableCell>
          <TableCell>What they did</TableCell>
          <TableCell>Where</TableCell>
          <TableCell aria-label="Open" />
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.length === 0 && (
          <TableRow>
            <TableCell colSpan={5} sx={{ height: 64, textAlign: 'center', color: 'text.secondary' }}>
              {empty}
            </TableCell>
          </TableRow>
        )}
        {rows.map((v) => {
          const open = p.openId === v.id;
          const bg = open ? { '& > td': { bgcolor: 'action.hover', borderBottom: 0 } } : {};
          return (
            <React.Fragment key={v.id}>
              <TableRow hover {...rowProps(v, p.onToggle)} sx={{ ...FOCUS, ...bg, ...(p.fresh.has(v.id) ? NEW_ROW : {}) }}>
                <TableCell sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'normal' }}>
                  <When v={v} now={p.now} dot={p.dots} />
                </TableCell>
                <TableCell>{v.path ? <Box title={v.path} sx={PATH_SX}>{v.path}</Box> : '—'}</TableCell>
                <TableCell sx={{ py: 1.25 }}>
                  <Did v={v} />
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'text.secondary' }}>
                  {countryName(v.country) ?? <span title="Country not known">—</span>}
                </TableCell>
                <TableCell sx={{ p: '0 8px 0 0', textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <Actions v={v} open={open} onNavigate={p.onNavigate} onToggle={p.onToggle} />
                </TableCell>
              </TableRow>
              {open && (
                <TableRow sx={{ '&:hover': { bgcolor: 'transparent' } }}>
                  <TableCell colSpan={5} sx={{ p: 0, bgcolor: 'action.hover' }}>
                    <LiveVisitPanel ws={p.ws} visit={v} now={p.now} onNavigate={p.onNavigate} />
                  </TableCell>
                </TableRow>
              )}
            </React.Fragment>
          );
        })}
      </TableBody>
    </Table>
  );
}

VisitTable.propTypes = { empty: PropTypes.string, rows: PropTypes.array.isRequired };

function VisitStack({ rows, empty, ...p }) {
  if (rows.length === 0) {
    return (
      <Typography variant="body2" sx={{ px: 2, py: 2.5, color: 'text.secondary', borderTop: '1px solid', borderColor: 'divider' }}>
        {empty}
      </Typography>
    );
  }
  return (
    <Box sx={{ borderTop: '1px solid', borderColor: 'divider' }}>
      {rows.map((v) => {
        const open = p.openId === v.id;
        const cn = countryName(v.country);
        return (
          <Box key={v.id} sx={{ borderBottom: '1px solid', borderColor: 'divider', ...(open ? { bgcolor: 'action.hover' } : {}) }}>
            <Box
              {...rowProps(v, p.onToggle)}
              sx={{
                ...FOCUS,
                display: 'grid',
                gridTemplateColumns: 'auto minmax(0, 1fr) auto',
                gridTemplateAreas: '"when where act" "page page act" "did did act"',
                columnGap: 1.5,
                rowGap: 0.25,
                px: 2,
                py: 1.5,
                ...(p.fresh.has(v.id) ? NEW_ROW : {}),
              }}
            >
              <Typography variant="body2" component="span" sx={{ gridArea: 'when', fontWeight: 600 }}>
                <When v={v} now={p.now} dot={p.dots} />
              </Typography>
              <Typography
                variant="caption"
                component="span"
                sx={{ gridArea: 'where', alignSelf: 'center', justifySelf: 'end', maxWidth: '100%', textAlign: 'right', color: 'text.secondary', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
              >
                {cn ?? '—'}
              </Typography>
              <Box sx={(t) => ({ ...PATH_SX(t), gridArea: 'page', fontSize: 13 })} title={v.path ?? undefined}>
                {v.path ?? '—'}
              </Box>
              <Typography variant="caption" component="div" sx={{ gridArea: 'did', color: 'text.secondary' }}>
                <Did v={v} />
              </Typography>
              <Box sx={{ gridArea: 'act', alignSelf: 'center', display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Actions v={v} open={open} onNavigate={p.onNavigate} onToggle={p.onToggle} />
              </Box>
            </Box>
            {open && <LiveVisitPanel ws={p.ws} visit={v} now={p.now} onNavigate={p.onNavigate} />}
          </Box>
        );
      })}
    </Box>
  );
}

VisitStack.propTypes = { empty: PropTypes.string, rows: PropTypes.array.isRequired };

/**
 * @param {{ wide: boolean, rows: object[], empty: string, openId: string | null, onToggle: (id: string) => void,
 *   fresh: Set<string>, dots: boolean, now: number, ws: string, onNavigate: Function }} props
 */
export default function LiveVisitRows({ wide, ...props }) {
  return wide ? <VisitTable {...props} /> : <VisitStack {...props} />;
}

LiveVisitRows.propTypes = { wide: PropTypes.bool };
