import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import { useReducedMotion } from '../internals/reduced-motion';

/**
 * Site health while its read is on the way (redesign, "loading" state): the
 * page's final layout with its three headings already in place — the
 * What-to-fix card (two lines and one item row), five tiles each with its bar,
 * and the pages card (caption and six rows) — so nothing jumps when the data
 * lands. aria-busy for anyone not looking at it.
 */
const Line = ({ w, h = 14, sx = {} }) => {
  const animation = useReducedMotion() ? false : 'pulse';
  return <Skeleton animation={animation} variant="rounded" width={w} height={h} sx={{ my: 0.75, ...sx }} />;
};

Line.propTypes = { h: PropTypes.number, sx: PropTypes.object, w: PropTypes.oneOfType([PropTypes.number, PropTypes.string]).isRequired };

const Heading = ({ children }) => (
  <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 600 }}>{children}</Typography>
);

Heading.propTypes = { children: PropTypes.node };

export default function HealthSkeleton() {
  return (
    <Box role="status" aria-busy="true" aria-label="Loading your site’s speed" sx={{ display: 'grid', gap: 2 }}>
      <Card variant="outlined" sx={{ p: 0 }}>
        <Box sx={{ px: { xs: 2, sm: 2.5 }, pt: 2 }}><Heading>What to fix first</Heading></Box>
        <Box sx={{ px: { xs: 2, sm: 2.5 }, pb: 2 }}>
          <Line w="58%" h={16} />
          <Line w="32%" />
        </Box>
        <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', px: { xs: 2, sm: 2.5 }, py: 1.75, borderTop: 1, borderColor: 'divider' }}>
          <Line w={52} h={20} sx={{ borderRadius: 10, my: 0 }} />
          <Box sx={{ flex: 1 }}>
            <Line w="64%" />
            <Line w="46%" />
          </Box>
        </Box>
      </Card>
      <Box>
        <Heading>How fast for the typical visitor</Heading>
        <Line w="40%" />
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))', lg: 'repeat(5, minmax(0, 1fr))' }, gap: 2, mt: 1.5 }}>
          {[0, 1, 2, 3, 4].map((i) => (
            <Card key={i} variant="outlined" sx={{ p: 2 }}>
              <Line w="70%" />
              <Line w="45%" h={24} />
              <Line w="100%" h={8} sx={{ mt: 1.5 }} />
              <Line w="85%" />
              <Line w="60%" />
            </Card>
          ))}
        </Box>
      </Box>
      <Card variant="outlined" sx={{ p: 0 }}>
        <Box sx={{ px: { xs: 2, sm: 2.5 }, pt: 2 }}>
          <Heading>Pages with poor loads</Heading>
          <Line w="62%" />
        </Box>
        <Box sx={{ px: { xs: 2, sm: 2.5 }, pb: 2 }}>
          {[92, 80, 86, 74, 88, 70].map((w) => <Line key={w} w={`${w}%`} h={16} sx={{ my: 1.75 }} />)}
        </Box>
      </Card>
    </Box>
  );
}
