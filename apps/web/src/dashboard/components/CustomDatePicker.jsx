import * as React from 'react';
import { memo } from 'react';
import PropTypes from 'prop-types';
import dayjs from 'dayjs';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Popover from '@mui/material/Popover';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import CalendarTodayRoundedIcon from '@mui/icons-material/CalendarTodayRounded';
import { lazyRoom, retryFailedRooms } from '../internals/lazyRoom';
import { zoneWords } from '../internals/reportZone';

// C5: the date pickers are their own chunk (CustomRangeFields.jsx), fetched
// when the range button is pointed at, focused or opened, so "Custom range…"
// opens straight onto the fields.
const RangeFields = lazyRoom(() => import('./CustomRangeFields'));

// A fetch that fails says so inside the popover instead of taking the page
// down. lazyRoom never caches a failure: reopening "Custom range…" calls
// retryFailedRooms() and remounts this boundary, so the fields are fetched again.
class RangeFieldsBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Typography variant="body2" sx={{ p: 2, color: 'text.secondary', maxWidth: 280 }}>
        Couldn&rsquo;t load the date fields. Close this and open Custom range again.
      </Typography>
    );
  }
}
RangeFieldsBoundary.propTypes = { children: PropTypes.node };
const warmRangeFields = () => {
  RangeFields.preload('prefetch').catch(() => {});
};
/** Whether the pickers have arrived (tests). */
export const rangeFieldsLoaded = () => RangeFields.loaded();


// Pulsing green dot — "today" is the live, still-streaming day. When the
// connection is lost it stops pulsing and goes grey: no false liveness.
function LiveDot({ size = 8, healthy = true }) {
  return (
    <Box
      component="span"
      sx={(theme) => ({
        width: size,
        height: size,
        borderRadius: '50%',
        display: 'inline-block',
        flexShrink: 0,
        backgroundColor: healthy
          ? (theme.vars || theme).palette.success.main
          : (theme.vars || theme).palette.grey[400],
        ...(healthy && {
          animation: 'cvl-live-pulse 1.4s ease-in-out infinite',
          '@keyframes cvl-live-pulse': {
            '0%': { boxShadow: '0 0 0 0 rgba(76, 175, 80, 0.55)' },
            '70%': { boxShadow: '0 0 0 6px rgba(76, 175, 80, 0)' },
            '100%': { boxShadow: '0 0 0 0 rgba(76, 175, 80, 0)' },
          },
        }),
      })}
    />
  );
}

LiveDot.propTypes = {
  size: PropTypes.number,
  healthy: PropTypes.bool,
};

// ponytail: shortcut menu + custom from/to over the 13-day snapshot — swap for
// a real DateRangePicker once the app has live data deeper than Aug 8.
function CustomDatePicker({
  cal,
  rangeKey,
  custom,
  compare,
  onRangeChange,
  onCustomApply,
  onCompareChange,
  showCompare = true,
  dateScoped = true,
  liveHealthy = true,
  coverage = null,
  onNavigate = null,
}) {
  const { labels: DAY_LABELS, ranges: RANGES, days: DATA_DAYS } = cal;
  const MIN_DATE = dayjs(cal.startIso);
  const MAX_DATE = MIN_DATE.add(DATA_DAYS - 1, 'day');
  const [anchorEl, setAnchorEl] = React.useState(null);
  const [customAnchor, setCustomAnchor] = React.useState(null);
  const [openings, setOpenings] = React.useState(0); // remounts the fields' error boundary on reopen
  const [from, setFrom] = React.useState(MIN_DATE);
  const [to, setTo] = React.useState(MAX_DATE);

  const isCustom = rangeKey === 'custom' && custom;
  const win = cal.windowOf(rangeKey, custom);
  const baseLabel = isCustom
    ? `${DAY_LABELS[win.start]} – ${DAY_LABELS[win.end]}`
    : (RANGES.find((r) => r.key === rangeKey) ?? RANGES[RANGES.length - 1]).label;
  // Say the clamp out loud — a shorter-lived workspace silently shrinking the
  // window would otherwise misrepresent what the numbers cover.
  const label = win.clamped
    ? `${baseLabel} (only ${win.end - win.start + 1}d tracked)`
    : baseLabel;

  // Owner Q31 (CVL-580, 2026-10-29): plain grey words, not a disabled button. It was white and button-shaped, so it
  // read as a dead control; it only says this room has no date range.
  if (!dateScoped) {
    return (
      <Typography component="span" variant="body2" sx={{ color: 'text.secondary', display: 'inline-flex', alignItems: 'center', minHeight: 32, whiteSpace: 'nowrap' }}>
        Always current
      </Typography>
    );
  }

  const applyCustom = () => {
    const start = Math.max(0, Math.min(DATA_DAYS - 1, from.diff(MIN_DATE, 'day')));
    const end = Math.max(start, Math.min(DATA_DAYS - 1, to.diff(MIN_DATE, 'day')));
    onCustomApply({ start, end });
    onRangeChange('custom');
    setCustomAnchor(null);
    setAnchorEl(null);
  };

  return (
    <React.Fragment>
      <Button
        variant="outlined"
        size="small"
        startIcon={<CalendarTodayRoundedIcon fontSize="small" />}
        sx={{ minWidth: 'fit-content' }}
        onMouseEnter={warmRangeFields}
        onFocus={warmRangeFields}
        onClick={(event) => {
          warmRangeFields();
          setAnchorEl(event.currentTarget);
        }}
      >
        {rangeKey === 'today' && (
          <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, mr: 0.75 }}>
            <LiveDot healthy={liveHealthy} />
            <Typography
              component="span"
              variant="inherit"
              sx={{ color: liveHealthy ? 'success.main' : 'text.secondary', fontWeight: 600 }}
            >
              {liveHealthy ? 'Live' : 'Stalled'}
            </Typography>
            <Typography component="span" variant="inherit" sx={{ color: 'text.secondary' }}>
              ·
            </Typography>
          </Box>
        )}
        {label}
        {/* Home names the dates read instead, and its compare control says what
            they are compared to (CompareControl) — so no " · vs prior" there. */}
        {coverage != null ? (coverage ? ` · ${coverage}` : '') : compare && showCompare ? ' · vs prior' : ''}
      </Button>
      <Menu anchorEl={anchorEl} open={Boolean(anchorEl)} onClose={() => setAnchorEl(null)}>
        {RANGES.map((r) => (
          <MenuItem
            key={r.key}
            selected={!isCustom && r.key === rangeKey}
            onClick={() => {
              onRangeChange(r.key);
              setAnchorEl(null);
            }}
          >
            <ListItemText primary={r.label} />
            {r.key === 'today' && (
              <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75, ml: 2 }}>
                <LiveDot />
                <Typography variant="caption" sx={{ color: 'success.main', fontWeight: 600 }}>
                  Live
                </Typography>
              </Stack>
            )}
          </MenuItem>
        ))}
        <MenuItem
          selected={Boolean(isCustom)}
          onClick={(event) => {
            // Open on the range already on screen. The defaults above were set at
            // first render, before /summary named the site's first day, and could
            // sit before it — an invalid start the picker would show in red.
            setFrom(dayjs(cal.dateOfIndex(win.start)));
            setTo(dayjs(cal.dateOfIndex(win.end)));
            retryFailedRooms();
            setOpenings((n) => n + 1);
            setCustomAnchor(event.currentTarget);
          }}
        >
          Custom range…
        </MenuItem>
        {showCompare && <Divider />}
        {showCompare && (
          <MenuItem onClick={() => onCompareChange(!compare)}>
            <ListItemText primary="Compare vs prior period" />
            <Switch edge="end" size="small" checked={compare} sx={{ ml: 2 }} />
          </MenuItem>
        )}
        {/* K3: the days above are the site's report zone's days; the owner changes it in Settings. */}
        <Divider />
        {onNavigate ? (
          <MenuItem
            onClick={() => {
              setAnchorEl(null);
              onNavigate('settings', { section: 'settings-report-zone' });
            }}
          >
            <ListItemText
              primary={`Times in ${zoneWords().replace(/ time$/i, '')}`}
              slotProps={{ primary: { variant: 'caption', sx: { color: 'text.secondary' } } }}
            />
            <Typography variant="caption" sx={{ ml: 2, color: 'primary.main', fontWeight: 600 }}>
              Change
            </Typography>
          </MenuItem>
        ) : (
          <Typography variant="caption" component="p" sx={{ px: 2, py: 1, color: 'text.secondary' }}>
            {`Times in ${zoneWords().replace(/ time$/i, '')}`}
          </Typography>
        )}
      </Menu>
      <Popover
        open={Boolean(customAnchor)}
        anchorEl={customAnchor}
        onClose={() => setCustomAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      >
        <RangeFieldsBoundary key={openings}>
        <React.Suspense fallback={<Box data-range-loading="" sx={{ width: 280, height: 196 }} />}>
          <RangeFields
            from={from}
            to={to}
            minDate={MIN_DATE}
            maxDate={MAX_DATE}
            onFrom={setFrom}
            onTo={setTo}
            onCancel={() => setCustomAnchor(null)}
            onApply={applyCustom}
          />
        </React.Suspense>
        </RangeFieldsBoundary>
      </Popover>
    </React.Fragment>
  );
}

CustomDatePicker.propTypes = {
  cal: PropTypes.object.isRequired,
  compare: PropTypes.bool,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onCompareChange: PropTypes.func.isRequired,
  onCustomApply: PropTypes.func.isRequired,
  onRangeChange: PropTypes.func.isRequired,
  rangeKey: PropTypes.string,
  showCompare: PropTypes.bool,
  dateScoped: PropTypes.bool,
  liveHealthy: PropTypes.bool,
  coverage: PropTypes.string,
  onNavigate: PropTypes.func,
};

// L10: a room switch leaves this alone — its props are stable (memoised data, useCallback handlers).
export default memo(CustomDatePicker);
