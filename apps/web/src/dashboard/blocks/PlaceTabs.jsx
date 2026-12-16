import PropTypes from 'prop-types';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import { LOOK_C } from '../../shared-theme/lookC';

/**
 * The pages inside one place, as tabs (internals/places.js). Each tab is the page's own URL,
 * so Back, reload and a shared link land on the same tab. Scrolls sideways inside itself on
 * a phone; the page body never does. `wrap` (the SEO room, CVL-482 3.1): on a phone the tabs wrap onto a second
 * line instead, so none is ever out of sight, and the open one is underlined by itself (the sliding underline only
 * knows one line).
 */
export default function PlaceTabs({ tabs, page, onNavigate, label, wrap = false }) {
  // On a phone: the tabs wrap, the sliding underline goes, and the open tab is underlined by itself (the sliding
  // one's thickness, theme spacing 0.25).
  const phoneWrap = wrap ? (t) => ({
    [t.breakpoints.down('sm')]: {
      '& .MuiTabs-list': { flexWrap: 'wrap' },
      '& .MuiTabs-indicator': { display: 'none' },
      '& .MuiTab-root.Mui-selected': { boxShadow: `inset 0 calc(-1 * ${t.spacing(0.25)}) 0 currentColor` },
    },
  }) : null;
  return (
    <Tabs
      data-block="place-tabs"
      value={page}
      onChange={(_, next) => onNavigate(next)}
      variant={wrap ? 'standard' : 'scrollable'}
      // CVL-614 #19: an arrow where tabs run off the edge (phones too); it folds away at either end, as What to do's.
      scrollButtons="auto"
      allowScrollButtonsMobile
      aria-label={label}
      sx={[{ width: 1, minHeight: LOOK_C.tap, borderBottom: `${LOOK_C.line} solid`, borderColor: 'divider', '& .MuiTabs-scrollButtons.Mui-disabled': { width: 0 } }, phoneWrap]}
    >
      {tabs.map(([p, text]) => (
        <Tab key={p} value={p} label={text} sx={[{ minHeight: LOOK_C.tap, textTransform: 'none', fontSize: LOOK_C.type.body }, wrap ? { minWidth: { xs: 0, sm: 90 }, px: { xs: 1.25, sm: 2 } } : null]} />
      ))}
    </Tabs>
  );
}

PlaceTabs.propTypes = {
  tabs: PropTypes.arrayOf(PropTypes.arrayOf(PropTypes.node)).isRequired, // [page, label]; a label may carry a badge (SEO, CVL-482 3.1)
  page: PropTypes.oneOfType([PropTypes.string, PropTypes.oneOf([false])]).isRequired, // false: no tab lit (SEO's setup wizard)
  onNavigate: PropTypes.func.isRequired,
  label: PropTypes.string,
  wrap: PropTypes.bool,
};
