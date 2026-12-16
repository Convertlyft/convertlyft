import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import FilterBar from '../blocks/FilterBar';
import CompareControl from './CompareControl';
import CustomDatePicker from './CustomDatePicker';
import LiveChip from './home/LiveChip';
import { LOOK_C } from '../../shared-theme/lookC';

/**
 * CVL-388 S7-2 (Look C, approved 01–10): the one filter bar above every room, on a computer.
 * It draws the controls the header drew before — the period picker, the compare control (or the
 * "vs prior" chip off Home) — on the same handlers and the same URL, plus Home's "N on site now"
 * link. Sources and Phones & computers join it when a room filters by them (S7-3), never before:
 * a chip that changes nothing is a dead button. On a phone the drawer and Home's heading keep them.
 */
export default function ShellFilters({
  page, ws, cal, rangeKey, custom, compare, onRangeChange, onCustomApply, onCompareChange,
  showCompare, dateScoped, liveHealthy, homeLabels, onNavigate,
}) {
  const items = [];
  // The period control always shows: on a room with no dates (SEO, Settings…) it reads "Always current", as the header did.
  items.push({
    key: 'range',
    node: (
      <CustomDatePicker
        cal={cal}
        rangeKey={rangeKey}
        custom={custom}
        compare={compare}
        onRangeChange={onRangeChange}
        onCustomApply={onCustomApply}
        onCompareChange={onCompareChange}
        showCompare={showCompare}
        dateScoped={dateScoped}
        liveHealthy={liveHealthy}
        coverage={homeLabels ? (homeLabels.coverage ?? '') : null}
        onNavigate={onNavigate}
      />
    ),
  });
  if (dateScoped) {
    // Home says what it compares to, in dates; elsewhere one chip flips the same URL key.
    if (homeLabels) items.push({ key: 'compare', node: <CompareControl labels={homeLabels} compare={compare} onCompareChange={onCompareChange} /> });
    else if (showCompare) {
      items.push({
        key: 'compare',
        node: (
          <Chip
            size="small"
            label="vs prior"
            onClick={() => onCompareChange(!compare)}
            color={compare ? 'primary' : 'default'}
            variant={compare ? 'filled' : 'outlined'}
          />
        ),
      });
    }
  }
  // CVL-445 (/demo CLS): the chip is a tap target taller than the buttons; its slot holds that height before it loads,
  // so the bar (and the whole page under it) does not grow when it arrives.
  if (page === 'home' && ws) items.push({ key: 'live', node: <Box sx={{ minHeight: LOOK_C.tap, display: 'flex', alignItems: 'center' }}><LiveChip ws={ws} /></Box> });
  if (items.length === 0) return null;
  return (
    <Box data-shell="filters" sx={{ display: { xs: 'none', md: 'block' }, width: '100%' }}>
      <FilterBar items={items} />
    </Box>
  );
}

ShellFilters.propTypes = {
  page: PropTypes.string.isRequired,
  ws: PropTypes.string,
  cal: PropTypes.object.isRequired,
  rangeKey: PropTypes.string,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  compare: PropTypes.bool,
  onRangeChange: PropTypes.func.isRequired,
  onCustomApply: PropTypes.func.isRequired,
  onCompareChange: PropTypes.func.isRequired,
  showCompare: PropTypes.bool,
  dateScoped: PropTypes.bool,
  liveHealthy: PropTypes.bool,
  homeLabels: PropTypes.object,
  onNavigate: PropTypes.func.isRequired,
};
