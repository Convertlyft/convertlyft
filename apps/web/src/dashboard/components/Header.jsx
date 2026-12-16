import PropTypes from 'prop-types';
import Stack from '@mui/material/Stack';
import ShellFilters from './ShellFilters';
import NavbarBreadcrumbs from './NavbarBreadcrumbs';
import ColorModeIconDropdown from '../../shared-theme/ColorModeIconDropdown';
import BellSlot from './notifications/BellSlot';

import Search from './Search';
import AskOpenButton from './ask/AskOpenButton';

export default function Header({
  rangeKey,
  custom,
  compare,
  onRangeChange,
  onCustomApply,
  onCompareChange,
  showCompare,
  page,
  cal,
  onNavigate,
  dateScoped = true,
  liveHealthy = true,
  ws,
  pages,
  homeLabels = null,
  askOn = false,
}) {
  return (
    <Stack sx={{ display: { xs: 'none', md: 'flex' }, width: '100%', maxWidth: { sm: '100%', md: '1700px' }, gap: 2 }}>
    <Stack
      direction="row"
      sx={{
        display: { xs: 'none', md: 'flex' },
        width: '100%',
        alignItems: { xs: 'flex-start', md: 'center' },
        justifyContent: 'space-between',
        maxWidth: { sm: '100%', md: '1700px' },
        pt: 1.5,
      }}
      spacing={2}
    >
      <NavbarBreadcrumbs page={page} onNavigate={onNavigate} ws={ws} />
      <Stack direction="row" sx={{ gap: 1 }}>
        <Search onNavigate={onNavigate} ws={ws} pages={pages} />
        {/* CVL-661 Ask S10 (G12): Ask, next to Search on every page; nothing while Ask is off. */}
        <AskOpenButton page={page} on={askOn} />
        {/* S7-2: the period and compare controls are the room's filter bar now (ShellFilters, below). */}
        {/* #7: the bell, left of the account controls; neutral count, capped at 9+. */}
        <BellSlot placement="header" ws={ws} />
        <ColorModeIconDropdown />
      </Stack>
    </Stack>
    <ShellFilters
      page={page}
      ws={ws}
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
      homeLabels={homeLabels}
      onNavigate={onNavigate}
    />
    </Stack>
  );
}

Header.propTypes = {
  cal: PropTypes.object.isRequired,
  onNavigate: PropTypes.func.isRequired,
  compare: PropTypes.bool,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onCompareChange: PropTypes.func.isRequired,
  onCustomApply: PropTypes.func.isRequired,
  onRangeChange: PropTypes.func.isRequired,
  page: PropTypes.string,
  rangeKey: PropTypes.string,
  showCompare: PropTypes.bool,
  dateScoped: PropTypes.bool,
  liveHealthy: PropTypes.bool,
  ws: PropTypes.string,
  pages: PropTypes.array,
  homeLabels: PropTypes.object,
  askOn: PropTypes.bool,
};
