import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import CompareControl from '../CompareControl';
import CustomDatePicker from '../CustomDatePicker';

/**
 * The top of Home (app audit 2026-09-30): the site's name, and one line that
 * says how fresh the numbers are, today so far and what is left out — the
 * sentence that replaced "Real data from the convertlyft store as of 18:05:06".
 *
 * At phone width the period and compare controls sit right under it, on one
 * row: until now they lived only in the menu drawer, so the range could not be
 * changed without opening it. The drawer keeps them too.
 */
export default function HomeHeading({ name, parts, controls, hold = false }) {
  return (
    <Box component="header">
      {/* [removed when published: a note that named a real site or a private business detail] */}
      <Typography component="h1" variant="h5" sx={{ fontSize: { xs: '1rem', md: '1.25rem' }, fontVariantNumeric: 'normal', overflowWrap: 'anywhere' }}>
        {name}
      </Typography>
      {/* CVL-445 (/demo CLS): a phone sets one part a line, usually three once loaded ("Loading…" is one): their room is
          held while loading only, so a one-line state (first day, a failed read) leaves no gap. */}
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.25, minHeight: hold ? { xs: '4.29em', md: 0 } : undefined }}>
        {parts.map((p, i) => (
          <Box
            component="span"
            key={p}
            sx={{
              display: { xs: 'block', md: 'inline' },
              // A middle dot between parts at a desk; one part a line on a phone.
              '&::before': i ? { content: { xs: '""', md: '" · "' } } : undefined,
            }}
          >
            {p}
          </Box>
        ))}
      </Typography>
      {controls ? (
        <Box sx={{ display: { xs: 'flex', md: 'none' }, flexWrap: 'wrap', gap: 1, mt: 2 }}>
          <CustomDatePicker
            cal={controls.cal}
            rangeKey={controls.rangeKey}
            custom={controls.custom}
            compare={controls.compare}
            onRangeChange={controls.onRangeChange}
            onCustomApply={controls.onCustomApply}
            onCompareChange={controls.onCompareChange}
            showCompare
            liveHealthy={controls.liveHealthy}
            coverage={controls.labels.coverage ?? ''}
            onNavigate={controls.onNavigate}
          />
          <CompareControl short labels={controls.labels} compare={controls.compare} onCompareChange={controls.onCompareChange} />
        </Box>
      ) : null}
    </Box>
  );
}

HomeHeading.propTypes = {
  controls: PropTypes.object,
  hold: PropTypes.bool,
  name: PropTypes.string,
  parts: PropTypes.arrayOf(PropTypes.string).isRequired,
};
