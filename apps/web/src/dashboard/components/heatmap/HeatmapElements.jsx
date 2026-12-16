import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Tab from '@mui/material/Tab';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { tinted } from '../../internals/severity';
import { labelOf, moveRows, ownSel } from '../../internals/heatmapLabels';
import { VISIT_FLOOR, count, moveCardCaption, share, tapsCaption, tapsFoot } from '../../internals/heatmapPage';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

/**
 * What was tapped (or clicked), and where the finger or mouse moved, as two
 * tabs (Heatmaps redesign). Taps are links and buttons grouped by element, in
 * visits; the amber chip is the only colour on the page and always says "did
 * nothing", Friction's own warn. Movement is the old "Most active elements",
 * labelled by the page's own words (labelOf), counts in positions.
 *
 * The visible selector is the element's own segment; the full chain stays on
 * the line's title (OBS-20). Nothing anyone typed reaches these labels: the
 * tracker refuses to read fields at all.
 */
const NUM = { whiteSpace: 'nowrap', fontVariantNumeric: 'normal', verticalAlign: 'top' };

/** The element's words (and its chip, on the same line), then its own selector, the chain on hover. */
function Label({ label, chains, chip = null }) {
  return (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, rowGap: 0.25 }}>
        <Box component="span" title={label.full ?? label.text} sx={{ minWidth: 0, fontSize: 13.5, lineHeight: 1.35, overflowWrap: 'anywhere', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden' }}>
          {label.main ?? label.text}
        </Box>
        {label.more && <Box component="span" sx={{ fontSize: 13, lineHeight: 1.35, color: 'text.secondary', whiteSpace: 'nowrap' }}>{label.more}</Box>}
        {chip}
      </Box>
      <Typography
        component="span"
        title={chains.join('\n')}
        sx={{ display: 'block', mt: 0.125, fontFamily: 'monospace', fontSize: 11, color: 'text.secondary', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
      >
        {chains.map(ownSel).join(' + ')}
      </Typography>
    </>
  );
}
Label.propTypes = { chains: PropTypes.array.isRequired, chip: PropTypes.node, label: PropTypes.object.isRequired };

/** How many rows show before "Show all": 8 beside the map, 5 on a phone. */
function useRowLimit() {
  const [narrow, setNarrow] = React.useState(() => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 599.98px)').matches);
  React.useEffect(() => {
    const mq = window.matchMedia?.('(max-width: 599.98px)');
    if (!mq) return undefined;
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow ? 5 : 8;
}

export default function HeatmapElements({ d, reach, taps, data, tab, onTab, onFriction }) {
  const [all, setAll] = React.useState(false);
  const limit = useRowLimit();
  React.useEffect(() => setAll(false), [tab, taps, data]);
  if (!taps) {
    return (
      <Card role="status" variant="outlined" aria-busy="true" aria-label={`Loading what was ${d.verb}`} sx={{ mt: 2, p: 2.5 }}>
        {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} variant="rounded" height={28} sx={{ mt: i ? 1 : 0 }} />)}
      </Card>
    );
  }
  const above = Number(reach?.opened) >= VISIT_FLOOR;
  const els = taps.elements ?? [];
  const moves = data ? moveRows(data.elements) : [];
  const rows = tab === 'move' ? moves : els;
  const shown = all ? rows : rows.slice(0, limit);
  const more = !all && rows.length > limit ? (
    <Button size="small" variant="text" onClick={() => setAll(true)} sx={{ ml: -1, mt: 0.75 }}>{`Show all ${count(rows.length)}`}</Button>
  ) : null;
  return (
    <Card variant="outlined" component="section" aria-label={`What was ${d.verb}`} sx={{ mt: 2, p: { xs: 2, sm: 2.5 } }}>
      <Tabs value={tab} onChange={(e, v) => onTab(v)} variant="scrollable" allowScrollButtonsMobile={false} sx={{ minHeight: 0, mb: 1.25, borderBottom: 1, borderColor: 'divider' }}>
        <Tab value="taps" label={`${d.Nouns} · ${count(taps.totals?.clicks)}`} sx={{ minHeight: 0, py: 1, textTransform: 'none' }} />
        {/* F4: movement is a desktop view. */}
        {d.param === 'desktop' ? <Tab value="move" label={`${d.Mover} movement · ${data ? count(data.n) : '…'}`} disabled={!data} sx={{ minHeight: 0, py: 1, textTransform: 'none' }} /> : null}
      </Tabs>
      {tab === 'taps' ? (
        <Box role="tabpanel">
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mb: 1 }}>{tapsCaption(reach, taps, d)}</Typography>
          {els.length === 0 ? (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{`No link or button was ${d.verb} in these dates.`}</Typography>
          ) : (
            <Table size="small" sx={{ tableLayout: 'fixed' }}>
              <TableHead>
                <TableRow>
                  <TableCell>{`What was ${d.verb}`}</TableCell>
                  <TableCell align="right" sx={{ width: { xs: 72, sm: 82 } }}>Visits</TableCell>
                  <TableCell align="right" sx={{ width: { xs: 72, sm: 76 } }}>{d.Nouns}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((el) => {
                  // A row with no clicks that only "did nothing" counts the visits that hit it (critic polish).
                  const onlyDead = !Number(el.clicks) && Number(el.dead) > 0;
                  return (
                    <TableRow key={el.chain}>
                      <TableCell sx={{ verticalAlign: 'top' }}>
                        <Label
                          label={labelOf(el, false)}
                          chains={[el.chain]}
                          chip={Number(el.dead) > 0 ? <Chip size="small" label={`${count(el.dead)} did nothing`} sx={{ ...tinted('warn'), height: 20, fontSize: 11 }} /> : null}
                        />
                      </TableCell>
                      <TableCell align="right" sx={NUM}>{count(onlyDead ? el.deadVisits : el.visits)}</TableCell>
                      <TableCell align="right" sx={NUM}>{onlyDead ? '—' : count(el.clicks)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          {more}
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1.25 }}>
            {tapsFoot(taps.totals, d)}{' '}
            {onFriction && (
              <Link component="button" variant="caption" onClick={onFriction} sx={{ verticalAlign: 'baseline' }}>
                Open {ROOMS.friction.menu}
              </Link>
            )}
          </Typography>
        </Box>
      ) : (
        <Box role="tabpanel">
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mb: 1 }}>{moveCardCaption(data?.n ?? 0, d)}</Typography>
          {moves.length === 0 ? (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{`No ${d.mover} movement in these dates.`}</Typography>
          ) : (
            <Table size="small" sx={{ tableLayout: 'fixed' }}>
              <TableHead>
                <TableRow>
                  <TableCell>Part of the page</TableCell>
                  <TableCell align="right" sx={{ width: { xs: 80, sm: 92 } }}>Positions</TableCell>
                  {above && <TableCell align="right" sx={{ width: { xs: 56, sm: 64 } }}>Share</TableCell>}
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((r) => (
                  <TableRow key={r.chains.join('+')}>
                    <TableCell sx={{ verticalAlign: 'top' }}>
                      <Label label={r.label} chains={r.chains} />
                    </TableCell>
                    <TableCell align="right" sx={NUM}>{count(r.n)}</TableCell>
                    {above && <TableCell align="right" sx={NUM}>{share(r.n, data.n)}</TableCell>}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {more}
        </Box>
      )}
    </Card>
  );
}

HeatmapElements.propTypes = {
  d: PropTypes.object.isRequired,
  data: PropTypes.object,
  onFriction: PropTypes.func,
  onTab: PropTypes.func.isRequired,
  reach: PropTypes.object,
  tab: PropTypes.oneOf(['taps', 'move']).isRequired,
  taps: PropTypes.object,
};
