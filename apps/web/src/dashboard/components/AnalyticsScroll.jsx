import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { AnalyticsCard, PX } from './AnalyticsCard';
import { scrollModel } from '../internals/analyticsModel';
import { fullNumber } from '../internals/homeFormat';

/**
 * HOW FAR PEOPLE SCROLL (Analytics, redesigned — app audit 2026-09-30). Leads
 * with the bottom against its real base: page views that got a quarter of the
 * way down, because that is where scroll events start (the tag sends milestones
 * only for pages that can scroll). The card says what is not counted in the
 * same breath. Neutral bars, each with its count; its share is on hover.
 */

const COLS = { display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: { xs: 1, sm: 1.25 } };

export default function AnalyticsScroll({ scroll, pageviews, range }) {
  const m = scrollModel(scroll, pageviews);
  if (!m) {
    return (
      <AnalyticsCard id="an-scroll" title="How far people scroll">
        <Typography variant="body2" sx={{ color: 'text.secondary', px: PX, pt: 0.75, pb: 2.5 }}>
          No page view got a quarter of the way down in {range}.
        </Typography>
      </AnalyticsCard>
    );
  }
  return (
    <AnalyticsCard id="an-scroll" title="How far people scroll">
      <Box sx={{ px: PX, pt: 0.75, pb: 2.25 }}>
        <Typography variant="body1">{m.lead}</Typography>
        <Box role="img" aria-label="Page views reaching each depth" sx={{ ...COLS, height: 168, mt: 2, alignItems: 'end', borderBottom: 1, borderColor: 'divider' }}>
          {m.bars.map((b) => (
            <Box
              key={b.depth}
              title={`${b.share} of the page views that got a quarter of the way down`}
              sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%', minWidth: 0 }}
            >
              <Typography component="span" sx={{ mb: 0.5, fontSize: 12, fontWeight: 500, lineHeight: 1.3 }}>{fullNumber(b.n)}</Typography>
              <Box sx={{ width: '100%', maxWidth: { sm: 48 }, minHeight: 2, height: `${(b.ratio * 82).toFixed(1)}%`, borderRadius: '4px 4px 0 0', bgcolor: 'primary.main' }} />
            </Box>
          ))}
        </Box>
        <Box aria-hidden sx={{ ...COLS, mt: 0.75, textAlign: 'center' }}>
          {m.bars.map((b) => (
            <Typography key={b.depth} component="span" sx={{ fontSize: 11, color: 'text.secondary' }}>{b.depth}%</Typography>
          ))}
        </Box>
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1.5 }}>{m.note}</Typography>
      </Box>
    </AnalyticsCard>
  );
}

AnalyticsScroll.propTypes = {
  pageviews: PropTypes.arrayOf(PropTypes.number),
  range: PropTypes.string.isRequired,
  scroll: PropTypes.array,
};
