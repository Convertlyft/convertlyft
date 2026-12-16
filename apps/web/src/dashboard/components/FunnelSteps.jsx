import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import TableScroll from './TableScroll';
import { tinted } from '../internals/severity';
import { VISITS_LABEL, visitsHref } from '../internals/replay-inbox';
import { FUNNEL_WORDS } from '../../../../../packages/db/src/owner-words';
import { PAGE_TYPE_ONE } from '../../../../../packages/db/src/page-types/types';

// THE STEPS, ONCE (Funnels redesign, app audit 2026-09-30). One top-to-bottom
// table from md up: the step in words, a bar of those who started, People, Of
// those who started, Did not go on, Typical time to get here. Below md the SAME
// rows stack as a list, so nothing scrolls sideways at any count — at 390 the
// [removed when published: a note that named a real site or a private business detail]
// "left" count wrapped in its 76px column. Rows come from funnelPage.stepRows.
//
// Amber marks only the most-lost move's "did not go on", and the words "Most
// lost" travel with it. Counts are full numbers; shares are the one rounding.

const full = (n) => Number(n ?? 0).toLocaleString('en-US');
const NUM = { textAlign: 'right', whiteSpace: 'nowrap' };
const HIDDEN = { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };
const MUTED = { color: 'text.secondary' };
const WAS = { display: 'block', fontSize: 11.5, lineHeight: 1.3, color: 'text.secondary' };

function Num({ n }) {
  return (
    <Box
      component="span"
      sx={{ flexShrink: 0, width: 24, height: 24, borderRadius: '50%', border: 1, borderColor: 'divider', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: 'text.secondary' }}
    >
      {n}
    </Box>
  );
}
Num.propTypes = { n: PropTypes.number };

/** A bar of those who started: solid for this step, the rest a faint track. */
function Bar({ r }) {
  return (
    <Box role="img" aria-label={`${r.ofStarted} of those who started`} sx={{ height: 10, borderRadius: 5, bgcolor: 'background.inset', overflow: 'hidden', width: '100%' }}>
      <Box sx={{ height: '100%', borderRadius: 5, bgcolor: 'primary.main', width: `${r.width}%`, minWidth: r.people > 0 ? 2 : 0 }} />
    </Box>
  );
}
Bar.propTypes = { r: PropTypes.object.isRequired };

function Lost({ r, words = '' }) {
  if (r.lost == null) return <Box component="span" sx={MUTED}>—</Box>;
  const text = `${full(r.lost)} (${r.lostShare})${words}`;
  if (!r.most) return <Box component="span" sx={MUTED}>{text}</Box>;
  return (
    <Box component="span" sx={{ ...tinted('warn'), display: 'inline-flex', flexDirection: words ? 'row' : 'column', alignItems: words ? 'baseline' : 'flex-end', gap: words ? 1 : 0, borderRadius: 1, px: 1, py: 0.5, fontWeight: 600 }}>
      <span>{text}</span>
      <Box component="span" sx={{ fontSize: 11.5, fontWeight: 600 }}>Most lost</Box>
    </Box>
  );
}
Lost.propTypes = { r: PropTypes.object.isRequired, words: PropTypes.string };

/** CVL-889 S5: the visits behind a step's "Did not go on", in Visits (funnel-stopped.mjs: the funnel's own count). */
function Stopped({ r, stopHref, tall = false }) {
  if (!stopHref || !(r.lost > 0)) return null;
  return (
    <Link href={stopHref(r.number)} variant="caption" sx={{ display: 'flex', alignItems: 'center', justifyContent: tall ? 'flex-start' : 'flex-end', minHeight: tall ? 44 : 24 }}>
      {FUNNEL_WORDS.whoStopped} →
    </Link>
  );
}
Stopped.propTypes = { r: PropTypes.object.isRequired, stopHref: PropTypes.func, tall: PropTypes.bool };

/** At phone width the link sits in a 44px-high box, so it is a finger's size to tap.
 *  None for "/": every address contains it, so there is no one page it names. */
function Heat({ r, onHeatmap, tall = false }) {
  if (!onHeatmap) return null;
  // CVL-388 S16 (QA-075): a page-group step opens its type's busiest page; until that is known it shows nothing,
  // and when no page of the kind had visits it says so.
  if (r.pageType) {
    if (r.top === undefined) return null;
    if (r.top === null) return <Box sx={{ ...MUTED, fontSize: 12, mt: 0.5 }}>{FUNNEL_WORDS.noPageYet}</Box>;
  } else if (!r.path || r.path === '/') return null;
  const target = r.pageType ? r.top : r.path;
  const kind = r.pageType ? (PAGE_TYPE_ONE[r.pageType] ?? '').replace(/^(a|an|your) /i, '').toLowerCase() : null;
  return (
    <Box sx={tall ? { display: 'flex', alignItems: 'center', minHeight: 44 } : undefined}>
      {/* QA-005: a 24px tap target (WCAG 2.5.8), not 17px beside its neighbour. */}
      <Link component="button" type="button" variant="caption" onClick={() => onHeatmap(target)} sx={{ textAlign: 'left', minHeight: 24, display: 'inline-flex', alignItems: 'center' }}>
        {kind ? `${FUNNEL_WORDS.heatmapOfBusiest} ${kind} (${target}) →` : `Heatmap of the busiest ${r.path} page →`}
      </Link>
    </Box>
  );
}
Heat.propTypes = { onHeatmap: PropTypes.func, r: PropTypes.object.isRequired, tall: PropTypes.bool };

/**
 * E10 (SPEED-SCALE-BUILD): the recorded visits that reached this step, in Replays. An event step
 * matches on its event; a page step on its exact address (the step's own "address contains" can
 * be wider, so the list may be a subset). None for "/".
 */
function Visits({ r, ws, days = null }) {
  if (!ws) return null;
  // CVL-388 S16: "Visited" (step 1, every visit) is no event to list visits by.
  // CVL-388 S16 (QA-075): a page-group step's recordings are its busiest page's.
  if (r.pageType) {
    if (!r.top) return null;
    return (
      <Link href={visitsHref(ws, { path: r.top, window: days })} variant="caption" sx={{ display: 'flex', alignItems: 'center', minHeight: 24, textAlign: 'left' }}>
        {`${FUNNEL_WORDS.visitsOn} ${r.top} →`}
      </Link>
    );
  }
  const known = r.name?.key && r.name.key !== 'pageview' && r.name.key !== 'visit';
  const path = r.path && r.path !== '/' ? r.path : null;
  if (!known && !path) return null;
  const href = visitsHref(ws, { ...(known ? { event: r.name.key } : { path }), window: days });
  return (
    <Link href={href} variant="caption" sx={{ display: 'flex', alignItems: 'center', minHeight: 24, textAlign: 'left' }}>
      {VISITS_LABEL} →
    </Link>
  );
}
Visits.propTypes = { days: PropTypes.object, r: PropTypes.object.isRequired, ws: PropTypes.string };

export default function FunnelSteps({ rows, onHeatmap, ws, days = null, stopHref = null }) {
  return (
    <>
      <Box sx={{ display: { xs: 'none', md: 'block' }, border: 1, borderColor: 'divider', borderRadius: 1.5, overflow: 'hidden' }}>
        <TableScroll label="Funnel steps"><Table size="small">
          <TableHead>
            <TableRow>
              <TableCell sx={{ width: '32%' }}>Step</TableCell>
              <TableCell sx={{ width: '16%' }}><Box component="span" sx={HIDDEN}>Share of those who started</Box></TableCell>
              <TableCell sx={{ ...NUM, width: '11%' }}>Visits</TableCell>
              <TableCell sx={{ ...NUM, width: '13%', whiteSpace: 'normal' }}>Of those who started</TableCell>
              <TableCell sx={{ ...NUM, width: '15%' }}>Did not go on</TableCell>
              <TableCell sx={{ ...NUM, width: '13%', whiteSpace: 'normal' }}>Typical time to get here</TableCell>
            </TableRow>
          </TableHead>
          {/* Proportional figures: the theme's tabular ones space out en-US commas. */}
          <TableBody sx={{ '& td': { fontVariantNumeric: 'normal', py: 1.5 } }}>
            {rows.map((r) => (
              <TableRow key={r.number}>
                <TableCell>
                  <Box sx={{ display: 'flex', gap: 1.25, alignItems: 'flex-start' }}>
                    <Num n={r.number} />
                    <Box sx={{ minWidth: 0 }}>
                      <Box component="span" title={r.path ? `${r.name.key} · ${r.match === 'section' ? FUNNEL_WORDS.sectionTitle.replace('{path}', r.path) : `address contains ${r.path}`}` : r.name.key} sx={{ display: 'block', overflowWrap: 'anywhere', fontFamily: r.name.known ? undefined : 'monospace' }}>
                        {r.name.text}
                      </Box>
                      {r.name.raw ? <Box component="span" sx={{ ...WAS, fontFamily: 'monospace' }}>{r.name.raw}</Box> : null}
                      <Heat r={r} onHeatmap={onHeatmap} />
                      <Visits r={r} ws={ws} days={days} />
                    </Box>
                  </Box>
                </TableCell>
                <TableCell><Bar r={r} /></TableCell>
                <TableCell sx={NUM}>
                  {full(r.people)}
                  {r.was != null && <Box component="span" sx={WAS}>was {full(r.was)}</Box>}
                </TableCell>
                <TableCell sx={NUM}><Box component="p" sx={{ m: 0 }}>{r.ofStarted}</Box></TableCell>
                <TableCell sx={NUM}>
                  <Lost r={r} />
                  {r.wasLostShare && <Box component="span" sx={WAS}>was {r.wasLostShare}</Box>}
                  <Stopped r={r} stopHref={stopHref} />
                </TableCell>
                <TableCell sx={NUM}>{r.time ?? <Box component="span" sx={MUTED}>—</Box>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table></TableScroll>
      </Box>
      <Box component="ol" aria-label="Funnel steps" sx={{ display: { xs: 'block', md: 'none' }, listStyle: 'none', m: 0, p: 0, border: 1, borderColor: 'divider', borderRadius: 1.5 }}>
        {rows.map((r) => (
          <Box component="li" key={r.number} sx={{ px: 1.5, py: 1.5, '& + li': { borderTop: 1, borderColor: 'divider' } }}>
            <Box sx={{ display: 'flex', gap: 1.25, alignItems: 'center', mb: 1 }}>
              <Num n={r.number} />
              <Box sx={{ minWidth: 0 }}>
                <Typography component="span" variant="body1" sx={{ display: 'block', fontWeight: 500, overflowWrap: 'anywhere', fontFamily: r.name.known ? undefined : 'monospace' }}>
                  {r.name.text}
                </Typography>
                {/* CVL-763 follow-up (UX review a1 C4): a named step's raw event name, small underneath. */}
                {r.name.raw ? <Box component="span" sx={{ ...WAS, fontFamily: 'monospace' }}>{r.name.raw}</Box> : null}
              </Box>
            </Box>
            <Bar r={r} />
            <Typography variant="body2" sx={{ mt: 1 }}>
              <Box component="span" sx={{ whiteSpace: 'nowrap' }}>{full(r.people)} visits{r.was != null && ` (was ${full(r.was)})`}</Box>
              {' · '}
              <Box component="span" sx={{ whiteSpace: 'nowrap' }}>{r.ofStarted} of those who started</Box>
              {r.time && (
                <>
                  {' · '}
                  <Box component="span" sx={{ whiteSpace: 'nowrap' }}>typically {r.time} to get here</Box>
                </>
              )}
            </Typography>
            {r.lost != null && (
              <Typography variant="body2" component="div" sx={{ mt: 0.75 }}>
                <Lost r={r} words=" did not go on" />
                {r.wasLostShare && <Box component="span" sx={{ ...MUTED, whiteSpace: 'nowrap', display: 'block', mt: 0.25 }}>was {r.wasLostShare}</Box>}
                <Stopped r={r} stopHref={stopHref} tall />
              </Typography>
            )}
            <Heat r={r} onHeatmap={onHeatmap} tall />
            {/* The phone list shows the recordings too (the research found it never did). */}
            <Visits r={r} ws={ws} days={days} />
          </Box>
        ))}
      </Box>
    </>
  );
}

FunnelSteps.propTypes = {
  days: PropTypes.object,
  onHeatmap: PropTypes.func,
  rows: PropTypes.array.isRequired,
  stopHref: PropTypes.func,
  ws: PropTypes.string,
};
