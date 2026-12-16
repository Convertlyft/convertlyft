import PropTypes from 'prop-types';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Typography from '@mui/material/Typography';
import { RISE_IN } from '../internals/motion';

/**
 * The small stat tile — one label, one number, one line of context.
 *
 * ONE OF THESE, NOT THREE. This was `seo/SeoStatCard.jsx` (title / value /
 * caption, h5), plus an unexported near-copy inside `SearchConsoleSection.jsx`
 * (label / value, h6 and no caption). They sat on the same screens at different
 * type sizes, and the second one had no way to say why a number was missing.
 * The SEO version won because it is the one with the honest `—`.
 *
 * NO FALLBACKS. A null `value` renders an em dash and the caption carries the
 * reason. It must never render 0 for "we did not measure this": a zero is a
 * finding and an em dash is an absence, and this product does not blur the two.
 *
 * `StatCard.jsx` is a different component and stays: it is the large Home card
 * with a sparkline and a period-delta chip.
 */
export default function StatTile({ title, value, caption }) {
  return (
    <Card variant="outlined" sx={{ height: '100%', ...RISE_IN }}>
      <CardContent>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          {title}
        </Typography>
        <Typography variant="h5" component="div" sx={{ my: 0.5 }}>
          {value ?? '—'}
        </Typography>
        {caption ? (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {caption}
          </Typography>
        ) : null}
      </CardContent>
    </Card>
  );
}

StatTile.propTypes = {
  caption: PropTypes.string,
  title: PropTypes.string.isRequired,
  value: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
};

/**
 * The layout for a row of tiles. A flex row with flexGrow made the last row
 * stretch its one or two survivors to full width; an auto-fit grid keeps every
 * tile on the same column rhythm however many there are.
 */
export const STAT_GRID_SX = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
  gap: 2,
};
