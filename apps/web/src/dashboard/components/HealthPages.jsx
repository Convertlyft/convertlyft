import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import TableScroll from './TableScroll';
import SlowPageDrill from './SlowPageDrill';
import { pagesModel } from '../internals/healthPage';
import { SEVERITIES } from '../internals/severity';
import { estimatedIn } from '../internals/healthReport';

/**
 * "Pages with poor loads" (Site health redesign, section D). Ranked by how
 * many loads were poor (traffic-weighted, as before); the caption says so and
 * says how many of how many it shows. Counts are neutral ink — a count is not a
 * verdict. The page to start with carries an amber "Start here" and is open on
 * load; one row is open at a time. At phone width the table becomes a list of
 * tappable items, so nothing is cut off and nothing scrolls sideways.
 */

const START_SX = {
  ml: 0.75, height: 20, verticalAlign: 1, bgcolor: 'transparent',
  color: SEVERITIES.warn.ink, borderColor: SEVERITIES.warn.line,
  '& .MuiChip-label': { color: 'inherit', px: 0.75 },
};
const StartChip = () => <Chip size="small" variant="outlined" label="Start here" sx={START_SX} />;

const Chevron = ({ open }) => (
  <ChevronRightRoundedIcon
    aria-hidden="true"
    sx={{ color: 'text.secondary', transition: 'transform 150ms ease', transform: open ? 'rotate(90deg)' : 'none',
      '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
  />
);
Chevron.propTypes = { open: PropTypes.bool };

const NUM = { textAlign: 'right', whiteSpace: 'nowrap' };
const HIDDEN = { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };

export default function HealthPages({ data, from, to, openPath, onToggle, onNavigate = null, task = null }) {
  const m = pagesModel(data);
  // [removed when published: a note that named a real site or a private business detail]
  const pagesEst = estimatedIn(data, 'slowPages.visits');
  const pages = (data.slowPages ?? []).map((p) => (pagesEst ? { ...p, visitsEstimated: true } : p));
  const drill = (i, prefix) => (
    <SlowPageDrill
      id={`${prefix}-${i}`}
      page={pages[i]}
      from={from}
      to={to}
      onNavigate={onNavigate}
      task={task && task.item.page === pages[i].path ? task : null}
    />
  );
  return (
    <Card variant="outlined" id="health-pages" sx={{ p: 0, overflow: 'hidden' }}>
      <Box sx={{ px: { xs: 2, sm: 2.5 }, pt: 2, pb: m.rows.length ? 1.5 : 2 }}>
        <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 600 }}>Pages with poor loads</Typography>
        {m.caption && (
          <Typography variant="caption" sx={{ display: 'block', mt: 0.25, maxWidth: '110ch', color: 'text.secondary' }}>{m.caption}</Typography>
        )}
        {m.fewText && <Typography variant="body2" sx={{ mt: 0.5, color: 'text.secondary' }}>{m.fewText}</Typography>}
      </Box>
      {m.rows.length > 0 && (
        <>
          <Box sx={{ display: { xs: 'none', sm: 'block' }, borderTop: 1, borderColor: 'divider' }}>
            <TableScroll label="Pages with poor loads"><Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell sx={{ pl: 2.5 }}>Page</TableCell>
                  <TableCell sx={{ ...NUM, width: { sm: 110, md: 140 } }}>Measured loads</TableCell>
                  <TableCell sx={{ ...NUM, width: { sm: 90, md: 110 } }}>Poor loads</TableCell>
                  <TableCell sx={{ ...NUM, width: 96 }}>Share</TableCell>
                  <TableCell sx={{ width: { sm: 170, md: 230 } }}>Most often</TableCell>
                  <TableCell sx={{ width: 52 }}><Box component="span" sx={HIDDEN}>Open</Box></TableCell>
                </TableRow>
              </TableHead>
              {/* Proportional figures: the theme's tabular ones space out en-US commas ("1 , 778"). */}
              <TableBody sx={{ '& td': { fontVariantNumeric: 'normal' } }}>
                {m.rows.map((r, i) => {
                  const open = openPath === r.path;
                  return (
                    <React.Fragment key={r.path}>
                      <TableRow hover selected={open} data-health-row={i} onClick={() => onToggle(r.path)} sx={{ cursor: 'pointer', '& > td': open ? { borderBottomColor: 'transparent' } : {} }}>
                        <TableCell sx={{ pl: 2.5, overflowWrap: 'anywhere' }}>
                          <ButtonBase aria-expanded={open} aria-controls={`health-drill-t-${i}`} sx={{ display: 'inline', textAlign: 'left', font: 'inherit', borderRadius: 0.5 }}>
                            {r.path}
                          </ButtonBase>
                          {r.start && <StartChip />}
                        </TableCell>
                        <TableCell sx={NUM}>{r.n}</TableCell>
                        <TableCell sx={NUM}>{r.poor}</TableCell>
                        <TableCell sx={NUM}>
                          {r.few ? (
                            <>
                              <Box component="span" sx={{ color: 'text.secondary' }}>{r.share}</Box>
                              <Box component="span" sx={{ display: 'block', fontSize: 11.5, lineHeight: 1.3, color: 'text.secondary' }}>few loads</Box>
                            </>
                          ) : r.share}
                        </TableCell>
                        <TableCell>{r.most}</TableCell>
                        <TableCell sx={{ textAlign: 'center' }}><Chevron open={open} /></TableCell>
                      </TableRow>
                      {open && (
                        <TableRow sx={{ '&:hover': { bgcolor: 'transparent' } }}>
                          <TableCell colSpan={6} sx={{ p: 0 }}>{drill(i, 'health-drill-t')}</TableCell>
                        </TableRow>
                      )}
                    </React.Fragment>
                  );
                })}
              </TableBody>
            </Table></TableScroll>
          </Box>
          <Box component="ul" aria-label="Pages with poor loads" sx={{ display: { xs: 'block', sm: 'none' }, listStyle: 'none', m: 0, p: 0, borderTop: 1, borderColor: 'divider' }}>
            {m.rows.map((r, i) => {
              const open = openPath === r.path;
              return (
                <Box component="li" key={r.path} sx={{ '& + li': { borderTop: 1, borderColor: 'divider' } }}>
                  <ButtonBase
                    data-health-row={i}
                    aria-expanded={open}
                    aria-controls={`health-drill-m-${i}`}
                    onClick={() => onToggle(r.path)}
                    sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%', minHeight: 48, py: 1.5, pl: 2, pr: 1, textAlign: 'left',
                      bgcolor: open ? 'action.selected' : 'transparent' }}
                  >
                    <Box sx={{ flex: '1 1 auto', minWidth: 0 }}>
                      <Typography component="span" variant="body2" sx={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>
                        {r.path}
                        {r.start && <StartChip />}
                      </Typography>
                      <Typography component="span" variant="body2" sx={{ display: 'block', mt: 0.25 }}>
                        {`${r.poor} poor of ${r.n} measured · ${r.share}`}
                        {r.few && <Box component="span" sx={{ color: 'text.secondary' }}> (few loads)</Box>}
                      </Typography>
                      <Typography component="span" variant="caption" sx={{ display: 'block', mt: 0.25, color: 'text.secondary' }}>
                        {`Most often: ${r.mostLower}`}
                      </Typography>
                    </Box>
                    <Chevron open={open} />
                  </ButtonBase>
                  {open && drill(i, 'health-drill-m')}
                </Box>
              );
            })}
          </Box>
        </>
      )}
    </Card>
  );
}

HealthPages.propTypes = {
  data: PropTypes.object.isRequired,
  from: PropTypes.string,
  onNavigate: PropTypes.func,
  onToggle: PropTypes.func.isRequired,
  openPath: PropTypes.string,
  task: PropTypes.shape({ item: PropTypes.object.isRequired }),
  to: PropTypes.string,
};
