import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Grid from '@mui/material/Grid';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import { useReducedMotion } from '../reduced-motion';

/**
 * The loading state for every surface in this app.
 *
 * WHY THESE AND NOT A SPINNER. A centred spinner says "wait" and nothing else:
 * it is the same 28px circle whether what is arriving is four numbers, a table
 * of forty rows, or a heatmap. Every one of those surfaces then reflows the
 * page the instant data lands. A skeleton in the SHAPE of the surface says what
 * is coming and reserves its box, so nothing jumps. That is the entire claim
 * made here — it is a layout placeholder, not a progress bar, and it must never
 * be read as one.
 *
 * WHAT THESE ARE NOT ALLOWED TO DO. A skeleton stands in for a box whose
 * CONTENTS are still in flight. It must never stand in for a surface that has
 * no data to show, or for a measurement this product cannot make: those states
 * say so in words (see EmptyState, and the honest lines each grid writes for
 * itself). Drawing a plausible-looking chart outline where the real answer is
 * "we cannot see this yet" would make a limitation look like a delay.
 *
 * Motion: MUI's `wave` sweep, off entirely under `prefers-reduced-motion`.
 */

/** The shared box metrics, so a placeholder lines up with the real element. */
const H = { title: 22, caption: 16, big: 40, row: 20 };

function useAnim() {
  return useReducedMotion() ? false : 'wave';
}

/** One outlined card holding a title, a big number and a sparkline block. */
export function TileSkeleton({ chart = true }) {
  const animation = useAnim();
  return (
    <Card variant="outlined" sx={{ height: '100%' }}>
      <CardContent>
        <Skeleton animation={animation} variant="text" width="55%" height={H.title} />
        <Skeleton animation={animation} variant="text" width="40%" height={H.big} />
        <Skeleton animation={animation} variant="text" width="70%" height={H.caption} />
        {chart && (
          <Skeleton animation={animation} variant="rounded" height={50} sx={{ mt: 1 }} />
        )}
      </CardContent>
    </Card>
  );
}
TileSkeleton.propTypes = { chart: PropTypes.bool };

/** A card whose body is one chart of a known height. */
export function ChartSkeleton({ height = 250 }) {
  const animation = useAnim();
  return (
    <Card variant="outlined" sx={{ width: '100%' }}>
      <CardContent>
        <Skeleton animation={animation} variant="text" width="35%" height={H.title} />
        <Skeleton animation={animation} variant="text" width="20%" height={H.big} />
        <Skeleton animation={animation} variant="rounded" height={height} sx={{ mt: 1 }} />
      </CardContent>
    </Card>
  );
}
ChartSkeleton.propTypes = { height: PropTypes.number };

/** A header row plus `rows` body rows, at table rhythm. */
export function TableSkeleton({ rows = 6, cols = 4 }) {
  const animation = useAnim();
  const widths = ['45%', '18%', '18%', '14%', '14%', '14%'];
  return (
    <Card variant="outlined" sx={{ width: '100%' }}>
      <CardContent>
        <Skeleton animation={animation} variant="text" width="30%" height={H.title} />
        <Skeleton animation={animation} variant="text" width="60%" height={H.caption} sx={{ mb: 1.5 }} />
        {Array.from({ length: rows + 1 }, (_, r) => (
          <Stack key={r} direction="row" spacing={2} sx={{ py: 0.5, alignItems: 'center' }}>
            {Array.from({ length: cols }, (_, c) => (
              <Skeleton
                key={c}
                animation={animation}
                variant="text"
                height={H.row}
                sx={{ width: widths[c] ?? '14%', flexGrow: c === 0 ? 1 : 0, opacity: r === 0 ? 0.6 : 1 }}
              />
            ))}
          </Stack>
        ))}
      </CardContent>
    </Card>
  );
}
TableSkeleton.propTypes = { cols: PropTypes.number, rows: PropTypes.number };

/** A row of small stat tiles, on the same auto-fit rhythm as STAT_GRID_SX. */
export function TilesSkeleton({ count = 4 }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 2 }}>
      {Array.from({ length: count }, (_, i) => (
        <TileSkeleton key={i} chart={false} />
      ))}
    </Box>
  );
}
TilesSkeleton.propTypes = { count: PropTypes.number };

/** Stacked short entries — a session timeline, a moment list, a feed. */
export function TimelineSkeleton({ rows = 7 }) {
  const animation = useAnim();
  return (
    <Stack spacing={1.25} sx={{ width: '100%' }}>
      {Array.from({ length: rows }, (_, i) => (
        <Stack key={i} direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
          <Skeleton animation={animation} variant="circular" width={16} height={16} />
          <Skeleton
            animation={animation}
            variant="text"
            height={H.row}
            sx={{ width: `${88 - (i % 4) * 12}%` }}
          />
        </Stack>
      ))}
    </Stack>
  );
}
TimelineSkeleton.propTypes = { rows: PropTypes.number };

/** One large rounded block — a heatmap frame, a replay stage, a screenshot. */
export function StageSkeleton({ height = 320 }) {
  const animation = useAnim();
  return <Skeleton animation={animation} variant="rounded" height={height} sx={{ width: '100%' }} />;
}
StageSkeleton.propTypes = { height: PropTypes.number };

/**
 * The default page shape: a heading, the line under it, a row of tiles and the
 * two charts beneath. It is the layout most surfaces here actually have, which
 * is why it is what a caller gets when it names no shape.
 */
function PageSkeleton() {
  const animation = useAnim();
  return (
    <Box sx={{ width: '100%' }}>
      <Skeleton animation={animation} variant="text" width={220} height={H.title} />
      <Skeleton animation={animation} variant="text" width="45%" height={H.caption} sx={{ mb: 2 }} />
      <Grid container spacing={2} columns={12}>
        {[0, 1, 2, 3].map((i) => (
          <Grid key={i} size={{ xs: 12, sm: 6, lg: 3 }}>
            <TileSkeleton />
          </Grid>
        ))}
        <Grid size={{ xs: 12, md: 6 }}>
          <ChartSkeleton />
        </Grid>
        <Grid size={{ xs: 12, md: 6 }}>
          <ChartSkeleton />
        </Grid>
      </Grid>
    </Box>
  );
}

/** A tile row over a table — the shape every SEO tab actually has. */
function SectionSkeleton() {
  return (
    <Stack spacing={2} sx={{ width: '100%' }}>
      <TilesSkeleton count={4} />
      <TableSkeleton rows={5} cols={4} />
    </Stack>
  );
}

const SHAPES = {
  page: () => <PageSkeleton />,
  section: () => <SectionSkeleton />,
  table: () => <TableSkeleton />,
  tiles: () => <TilesSkeleton />,
  chart: () => <ChartSkeleton />,
  timeline: () => <TimelineSkeleton />,
  stage: () => <StageSkeleton />,
};

export const SKELETON_SHAPES = Object.keys(SHAPES);

/**
 * The whole app before anything has loaded — sidebar rail, top bar, page.
 *
 * This one is not for a slow endpoint. It is the sign-in check on first paint
 * (Dashboard's AUTH_GATE), which used to be a spinner alone on an empty white
 * page: the first thing a paying owner sees, and the least informative frame
 * this product has. The rail and bar are where they will actually be, so the
 * app does not appear to assemble itself out of nothing.
 */
export function AppShellSkeleton() {
  const animation = useAnim();
  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      <Box
        sx={{
          display: { xs: 'none', md: 'block' },
          width: 240,
          flexShrink: 0,
          borderRight: '1px solid',
          borderColor: 'divider',
          p: 2,
        }}
      >
        <Skeleton animation={animation} variant="rounded" height={36} sx={{ mb: 3 }} />
        {Array.from({ length: 7 }, (_, i) => (
          <Skeleton animation={animation} variant="rounded" height={28} sx={{ mb: 1 }} key={i} />
        ))}
      </Box>
      <Box sx={{ flexGrow: 1, p: 3 }}>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'center', mb: 3 }}>
          <Skeleton animation={animation} variant="text" width={180} height={H.title} />
          <Box sx={{ flexGrow: 1 }} />
          <Skeleton animation={animation} variant="rounded" width={132} height={32} />
          <Skeleton animation={animation} variant="circular" width={32} height={32} />
        </Stack>
        <PageSkeleton />
      </Box>
    </Box>
  );
}

/** Named entry point — `<SurfaceSkeleton shape="table" />`. */
export default function SurfaceSkeleton({ shape = 'page' }) {
  return (SHAPES[shape] ?? SHAPES.page)();
}
SurfaceSkeleton.propTypes = { shape: PropTypes.oneOf(Object.keys(SHAPES)) };
