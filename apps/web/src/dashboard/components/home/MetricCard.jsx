import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Snackbar from '@mui/material/Snackbar';
import Typography from '@mui/material/Typography';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { brand, gray } from '../../../shared-theme/themePrimitives';
import { fullNumber, tileNumber } from '../../internals/homeFormat';
import {
  cameBackLine,
  conversionLimit,
  METRICS,
  metricFor,
  rateOneDp,
  channelMix,
  chartModel,
  deltaPill,
  homeSplit,
  noSalesNote,
  tileCaption,
  tileLead,
  tileValue,
} from '../../internals/homeMetrics';
import { shownTiles, tileOptions } from '../../internals/homeTiles';
import { useHomeTiles } from '../../internals/useHomeTiles';
import { tinted } from '../../internals/severity';
import { CONFIRM, ourGuess } from '../../internals/siteTypeCopy';
import { TermTip } from '../MetricTerm';
import EditTilesDialog from './EditTilesDialog';
import { HomeChart as MetricChart } from '../roomTable';

// C5 (master plan 7.5): the chart library is its own chunk (roomTable.js
// HomeChart). A returning browser starts it with the session check
// (shell/start-early.js), pointing at Home fetches it, and Home's mount fetches
// it as the last resort. Until it lands Home shows the same placeholder it shows
// while the numbers load, so the chart draws in a box already the right size.

/**
 * Home's ONE METRIC CARD (app audit 2026-09-30): three tiles — Visits, From paid
 * ads, Conversions unless the person chose others with the pencil (Edit tiles,
 * touch-ups 2026-10-12) — and one chart that follows the tile picked, then where the
 * visits came from. It replaces three stat cards, the busiest-page card and two
 * charts that answered one question six ways. Every figure and sentence comes
 * from internals/homeMetrics.js; this file only draws.
 */

const GUTTER = { xs: 1.5, sm: 2, md: 2.5 };

function Pill({ pill }) {
  if (!pill) return null;
  const tone = pill.tone === 'neutral' ? { variant: 'outlined' } : { sx: tinted(pill.tone) };
  // CVL-921 S5: the pill's own words (`prefix`, "from a visit") from a tablet up; a phone has no room, and the tile's line says it.
  const label = pill.prefix ? <><Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{pill.prefix} </Box>{pill.text}</> : pill.text;
  return <Chip component="span" size="small" label={label} title={pill.aria} {...tone} />;
}

Pill.propTypes = { pill: PropTypes.object };

function Tile({ k, index, period, selected, onSelect, loading, siteType = null, rateShown = false }) {
  // CVL-388 S10: the result and its rate in the words of the site's type.
  const M = metricFor(k, siteType);
  const id = `home-tile-${k}`;
  const missing = loading ? null : tileOptions(period, siteType).find((o) => o.key === k);
  const unmeasured = Boolean(missing && !missing.available);
  const value = loading || unmeasured ? null : tileValue(period, k, siteType);
  const pill = loading || unmeasured ? null : deltaPill(period, k, siteType);
  const cap = loading || unmeasured ? null : tileCaption(period, k, siteType);
  // The one line a tile keeps: what the figure is a part of ("81% of visits"). A rate never hides its denominator.
  // #977 PRE-PASS: the result's "15.5% of visits" is the rate tile's own figure; said once when both show.
  // CVL-921 S5: a result that includes some with no visit keeps its two parts on the tile, rate tile or not.
  const split = loading || unmeasured || k !== 'conversions' ? null : homeSplit(period, siteType);
  const lead = loading || unmeasured || (k === 'conversions' && rateShown && !split) ? '' : tileLead(period, k, siteType);
  const full = value == null ? '' : M.rate ? `${rateOneDp(value)} ${M.noun[1]}` : `${fullNumber(value)} ${value === 1 ? M.noun[0] : M.noun[1]}`;
  // Everything else the old caption said, and the limit on a rate, rides in the tooltip.
  const definition = [M.tip, cap?.wide, loading || unmeasured ? '' : cameBackLine(period, k), k === 'conversions' ? conversionLimit(siteType) : '', unmeasured ? missing.reason : ''].filter(Boolean).join(' ');
  // Inside a <button>, so every child is a span (phrasing content only).
  return (
    <ButtonBase
      disabled={loading}
      aria-disabled={unmeasured || undefined}
      aria-pressed={unmeasured ? undefined : selected}
      aria-label={loading ? M.label : unmeasured ? `${M.label}: ${missing.short.toLowerCase()}` : `${M.label}: ${split ? split.line : full}${pill ? `, ${pill.aria}` : ''}`}
      aria-describedby={`${id}-cap`}
      onClick={() => !unmeasured && onSelect(k)}
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        justifyContent: 'center',
        textAlign: 'left',
        minWidth: 0,
        minHeight: 68,
        py: 1,
        px: { xs: 1.5, sm: 2, md: 2.5 },
        bgcolor: selected ? 'action.selected' : 'transparent',
        borderBottom: 2,
        borderColor: selected ? 'text.primary' : 'transparent',
        borderLeft: { xs: index % 2 ? 1 : 0, sm: index > 0 ? 1 : 0 },
        borderLeftColor: 'divider',
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
      }}
    >
      {/* The label opens its definition — the shared small tooltip (MetricTerm.jsx,
          owner decision 2026-10-04): hover, keyboard focus on the tile, or a tap. */}
      <TermTip
        inButton
        label={M.label}
        definition={definition}
        sx={{ color: 'text.secondary', alignSelf: 'flex-start', fontSize: '0.8125rem', lineHeight: 1.4 }}
      />
      <Box component="span" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1, rowGap: 0 }}>
        {loading ? (
          <Skeleton component="span" variant="rounded" width={56} height={26} sx={{ my: '2px', display: 'block' }} />
        ) : (
          // A figure, not a heading. Proportional digits: the theme's tabular ones
          // set "385.5K" with a gap around the point.
          <Typography component="span" title={full} sx={{ fontSize: { xs: '1.25rem', sm: '1.375rem' }, fontWeight: 600, fontVariantNumeric: 'normal', lineHeight: 1.3 }}>
            {unmeasured || value == null ? '—' : M.rate ? rateOneDp(value) : tileNumber(value)}
          </Typography>
        )}
        <Pill pill={pill} />
        <Box component="span" id={`${id}-cap`} sx={{ color: 'text.secondary', typography: 'caption', minWidth: 0 }}>
          {loading ? null : unmeasured ? missing.short : lead}
        </Box>
      </Box>
    </ButtonBase>
  );
}

Tile.propTypes = {
  index: PropTypes.number.isRequired,
  k: PropTypes.string.isRequired,
  loading: PropTypes.bool,
  onSelect: PropTypes.func.isRequired,
  period: PropTypes.object,
  selected: PropTypes.bool,
  siteType: PropTypes.string,
  rateShown: PropTypes.bool,
  onNavigate: PropTypes.func,
};

// Four shades, none of them green, amber or red: brand, near-ink, a second
// blue and grey. Paid, direct and everything else are each at least 3:1 against
// paper and their neighbour (the mockup's source notes measured them). Organic
// search (2026-10-13) is 9.9:1 on light paper (brand 700) and 10.6:1 on dark
// paper (brand 200), but only 1.8:1 / 1.4:1 against Direct beside it and
// 2.9:1 against Everything else; the 2px gap and the legend, which names every
// segment with its count, carry it.
const MIX = {
  paid: { bgcolor: 'primary.main' },
  direct: (theme) => ({ bgcolor: gray[900], ...theme.applyStyles('dark', { bgcolor: gray[100] }) }),
  organic: (theme) => ({ bgcolor: brand[700], ...theme.applyStyles('dark', { bgcolor: brand[200] }) }),
  other: (theme) => ({ bgcolor: gray[400], ...theme.applyStyles('dark', { bgcolor: gray[500] }) }),
};

function Mix({ period }) {
  const mix = channelMix(period);
  if (!mix.total) return null;
  const aria = mix.segments.map((s) => `${s.label} ${s.share}`).join(', ');
  return (
    <Box sx={{ borderTop: 1, borderColor: 'divider', px: GUTTER, py: 2 }}>
      <Box role="img" aria-label={`Where these visits came from: ${aria}`} sx={{ display: 'flex', gap: '2px', height: 8, borderRadius: 1, overflow: 'hidden' }}>
        {mix.segments.map((s) => (
          <Box key={s.key} sx={[{ width: `${(s.n / mix.total) * 100}%`, minWidth: 2 }, MIX[s.key]]} />
        ))}
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, mt: 1.25 }}>
        {mix.segments.map((s) => (
          <Typography key={s.key} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}>
            <Box component="span" aria-hidden sx={[{ width: 10, height: 10, borderRadius: '2px', flexShrink: 0 }, MIX[s.key]]} />
            {`${s.label} ${fullNumber(s.n)} (${s.share})`}
          </Typography>
        ))}
      </Box>
      {mix.before ? (
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>
          {mix.before}
        </Typography>
      ) : null}
    </Box>
  );
}

Mix.propTypes = { period: PropTypes.object.isRequired };

function Note({ parts }) {
  return (
    <Typography variant="body2" sx={{ borderTop: 1, borderColor: 'divider', px: GUTTER, py: 1.5 }}>
      {parts.map((p, i) =>
        p.href ? (
          <Link key={i} href={p.href} underline="always" sx={{ color: 'text.primary' }}>
            {p.text}
          </Link>
        ) : p.onClick ? (
          <Link key={i} component="button" type="button" onClick={p.onClick} underline="always" sx={{ color: 'text.primary', font: 'inherit', verticalAlign: 'baseline' }}>
            {p.text}
          </Link>
        ) : (
          <React.Fragment key={i}>{p.text}</React.Fragment>
        ),
      )}
    </Typography>
  );
}

Note.propTypes = { parts: PropTypes.array.isRequired };

// CVL-388 S10 (journey J1): the tile picked opens the room that shows the same number for the same days.
// Visits, the result and its rate are Traffic's Visits and Converted tiles for the same dates (J1 checks they
// read the same); From Google is counted inside Traffic's "Google & other search", so it says so instead.
const SAME_IN_TRAFFIC = ['sessions', 'conversions', 'resultRate'];
/** CVL-445: the chart's own height (MetricChart: its caption, the 200/260 px plot and its legend), held while it loads. */
const CHART_HOLD = { xs: 262, sm: 322 };

/** The space the "See it in Traffic" line and the channel mix take, held while the numbers load. */
function LoadingFoot() {
  return (
    <Box aria-hidden="true">
      <Box sx={{ px: GUTTER, pb: 1.5 }}><Skeleton variant="text" width={140} /></Box>
      {/* The mix's bar and legend: two to four legend lines, wider on a phone (measured on /demo: 185 / 135 px). */}
      <Box sx={{ borderTop: 1, borderColor: 'divider', px: GUTTER, py: 2, minHeight: { xs: 185, sm: 135 } }}>
        <Skeleton variant="rounded" height={8} />
        <Skeleton variant="text" width="80%" sx={{ mt: 1.25 }} />
      </Box>
    </Box>
  );
}

function SeeInRoom({ metric, onNavigate }) {
  if (!onNavigate) return null;
  const same = SAME_IN_TRAFFIC.includes(metric);
  if (!same && metric !== 'google') return null;
  return (
    <Typography variant="body2" data-home="see-in-room" sx={{ px: GUTTER, pb: 1.5 }}>
      <Link component="button" underline="always" onClick={() => onNavigate('analytics', {})} sx={{ color: 'text.primary', verticalAlign: 'baseline' }}>
        {same ? 'See it in Traffic' : 'See search in Traffic'}
      </Link>
      {same ? null : <Box component="span" sx={{ color: 'text.secondary' }}>{' — Traffic counts Google together with other search engines, so its number there is larger.'}</Box>}
    </Typography>
  );
}
SeeInRoom.propTypes = { metric: PropTypes.string.isRequired, onNavigate: PropTypes.func };

/** CVL-921 S8: the result word comes from the site type; while that type is our guess, Home says so, with the step that settles it. */
export function OurGuess({ siteType, onNavigate = null }) {
  return (
    <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', px: GUTTER, pb: 1 }}>
      {ourGuess(metricFor('conversions', siteType).label, siteType)}
      {onNavigate ? (
        <>
          {' '}
          <Link component="button" underline="always" onClick={() => onNavigate('settings', { section: 'site' })} sx={{ color: 'text.primary', verticalAlign: 'baseline' }}>
            {CONFIRM}
          </Link>
        </>
      ) : null}
    </Typography>
  );
}

OurGuess.propTypes = { onNavigate: PropTypes.func, siteType: PropTypes.string.isRequired };

export default function MetricCard({ ws, period, cards, loading, siteType = null, guessed = false, onNavigate = null, aside = null }) {
  const { tiles: saved, save, saveFailed, clearSaveFailed } = useHomeTiles(ws);
  const tiles = shownTiles(saved, siteType);
  const [pick, setPick] = React.useState('sessions');
  const [editing, setEditing] = React.useState(false);
  // Start the chart chunk now, while /summary is still on its way.
  React.useEffect(() => {
    MetricChart.preload('prefetch').catch(() => {});
  }, []);
  const note = loading ? null : noSalesNote(period, { ws, cards, siteType });
  // The chart follows the tile picked; if that metric left the row, it follows the first.
  const metric = tiles.includes(pick) ? pick : tiles[0];
  const label = `Visits and ${metricFor('conversions', siteType).noun[1]}`;
  // S7-2 (Look C, approved 01): the tiles across, then What to do (aside) beside the chart.
  return (
    <Box sx={{ display: 'grid', gap: 3 }}>
    <Card variant="outlined" component="section" aria-label={label} aria-busy={loading || undefined} sx={{ p: 0 }}>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: `repeat(${tiles.length}, minmax(0, 1fr)) auto` }, alignItems: 'stretch' }}>
        {tiles.map((k, i) => (
          <Tile key={k} k={k} index={i} period={period} loading={loading} selected={metric === k} onSelect={setPick} siteType={siteType} rateShown={tiles.includes('resultRate')} />
        ))}
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', px: 0.5, justifySelf: { xs: 'end', sm: 'auto' } }}>
          <IconButton aria-label="Edit tiles" disabled={loading} onClick={() => setEditing(true)} sx={{ width: 44, height: 44 }}>
            <EditOutlinedIcon fontSize="small" />
          </IconButton>
        </Box>
      </Box>
      {!loading && tiles.includes('conversions') && !note ? (
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', px: GUTTER, pb: 1 }}>
          {conversionLimit(siteType)}
        </Typography>
      ) : null}
      {!loading && guessed && siteType ? <OurGuess siteType={siteType} onNavigate={onNavigate} /> : null}
      {note ? <Note parts={note} /> : null}
    </Card>
    <Box sx={{ display: 'grid', gap: 3, gridTemplateColumns: { xs: '1fr', lg: aside ? 'minmax(0, 1fr) minmax(0, 1fr)' : '1fr' }, alignItems: 'start' }}>
    {aside}
    <Card variant="outlined" component="section" aria-label={`${label} per day`} sx={{ p: 0, minWidth: 0 }}>
      <Box sx={{ px: GUTTER, pt: 2, pb: 1.5 }}>
        {loading ? (
          <Skeleton variant="rounded" sx={{ height: CHART_HOLD }} />
        ) : (
          <React.Suspense fallback={<Skeleton variant="rounded" sx={{ height: CHART_HOLD }} />}>
            {/* CVL-523: the chart says why visits step down on the rule's day (MetricChart, its lazy chunk). */}
            <MetricChart model={chartModel(period, metric, siteType)} ws={ws} from={period?.from} to={period?.to} />
          </React.Suspense>
        )}
      </Box>
      {/* CVL-445 (/demo CLS): while the numbers load, the link and the channel mix keep their space, so the
          sections below do not move when they arrive. */}
      {loading ? <LoadingFoot /> : <SeeInRoom metric={metric} onNavigate={onNavigate} />}
      {loading ? null : <Mix period={period} />}
      {loading ? null : <EditTilesDialog open={editing} options={tileOptions(period, siteType)} tiles={tiles} onClose={() => setEditing(false)} onSave={save} />}
      <Snackbar
        open={saveFailed}
        autoHideDuration={6000}
        onClose={clearSaveFailed}
        message="Couldn’t save your tile choice — it’ll reset next visit."
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      />
    </Card>
    </Box>
    </Box>
  );
}

MetricCard.propTypes = {
  cards: PropTypes.array,
  loading: PropTypes.bool,
  period: PropTypes.object,
  ws: PropTypes.string,
  siteType: PropTypes.string,
  guessed: PropTypes.bool,
  aside: PropTypes.node,
};
