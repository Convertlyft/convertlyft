import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';

/**
 * The frame every card on the redesigned Analytics page shares (app audit
 * 2026-09-30, 04-understand/analytics): a section named by its h2, an optional
 * evidence chip, tabs under the title, and full-bleed tables. The page has one
 * h1; each card's title says what it holds, so there are no section headings.
 */

/** Side padding inside a card: 16 px on a phone, 20 px from sm up. */
export const PX = { xs: 2, sm: 2.5 };

/** Table cells: dense at 390 so Rate stays on screen, the card's own edge at both ends. */
export const TABLE_SX = {
  '& table': { tableLayout: 'fixed', width: '100%' },
  '& th, & td': { px: { xs: 0.75, sm: 1.25 } },
  '& th:first-of-type, & td:first-of-type': { pl: PX },
  '& th:last-of-type, & td:last-of-type': { pr: { xs: 1.5, sm: 2.5 } },
  '& tbody tr:last-of-type td': { borderBottom: 0 },
  // Proportional figures: the theme's tabular ones set "1,030" with a gap at the comma.
  '& td': { fontVariantNumeric: 'normal' },
};

/** Shown at sm and up only, or only below it (390: columns fold into a caption line). */
export const WIDE = { display: { xs: 'none', sm: 'table-cell' } };
export const NARROW = { display: { xs: 'block', sm: 'none' } };

/** A cell's text in full, wrapped (CVL-580, owner: no truncated data). It was one line with an ellipsis from sm up and
 *  two lines at most on a phone, so "/microsoft-clarity-alternative" read "/microsoft-clarity…"; the title stays. */
export const FULL_TEXT = {
  display: 'block',
  minWidth: 0,
  overflowWrap: 'anywhere',
};
/** Paths, links and keys read in mono. */
export const MONO_SX = { fontFamily: 'fontFamilyMono', fontSize: 12.5 };

export const evidenceChipSx = { fontSize: 10.5, px: 1 };

export function AnalyticsCard({ id, title, chip = null, caption = null, children, sx }) {
  return (
    <Card
      variant="outlined"
      component="section"
      aria-labelledby={id}
      sx={{ p: 0, display: 'flex', flexDirection: 'column', gap: 0, minWidth: 0, overflow: 'hidden', ...sx }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1.25, rowGap: 0.5, px: PX, pt: 2 }}>
        <Typography component="h2" variant="h6" id={id} sx={{ fontSize: '1.0625rem' }}>
          {title}
        </Typography>
        {chip ? <Chip variant="outlined" label={chip.label} title={chip.title} sx={evidenceChipSx} /> : null}
      </Box>
      {caption ? (
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', px: PX, pt: 0.25 }}>
          {caption}
        </Typography>
      ) : null}
      {children}
    </Card>
  );
}

AnalyticsCard.propTypes = {
  caption: PropTypes.node,
  children: PropTypes.node,
  chip: PropTypes.shape({ label: PropTypes.string, title: PropTypes.string }),
  id: PropTypes.string.isRequired,
  sx: PropTypes.object,
  title: PropTypes.string.isRequired,
};

/** Tabs under a card's title; each tab names the panel it controls. */
export function CardTabs({ id, value, onChange, tabs, sx }) {
  return (
    <Tabs
      value={value}
      onChange={(_e, v) => onChange(v)}
      variant="scrollable"
      scrollButtons="auto" // CVL-614 #19: an arrow where tabs run off the edge, on phones too
      allowScrollButtonsMobile
      sx={{ px: PX, mt: 1.25, borderBottom: 1, borderColor: 'divider', '& .MuiTabs-scrollButtons.Mui-disabled': { width: 0 }, ...sx }}
    >
      {tabs.map(([v, label]) => (
        <Tab key={v} value={v} label={label} id={`${id}-tab-${v}`} aria-controls={`${id}-panel`} />
      ))}
    </Tabs>
  );
}

CardTabs.propTypes = {
  id: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  sx: PropTypes.object,
  tabs: PropTypes.arrayOf(PropTypes.array).isRequired,
  value: PropTypes.string.isRequired,
};

/** The panel a CardTabs row controls. */
export function TabPanel({ id, value, children }) {
  return (
    <Box role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${value}`} sx={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      {children}
    </Box>
  );
}

TabPanel.propTypes = { children: PropTypes.node, id: PropTypes.string.isRequired, value: PropTypes.string.isRequired };

/** A grey caption line at the foot of a card. */
export function Foot({ children, sx }) {
  return (
    <Typography variant="caption" component="p" sx={{ display: 'block', color: 'text.secondary', px: PX, py: 1.25, m: 0, ...sx }}>
      {children}
    </Typography>
  );
}

Foot.propTypes = { children: PropTypes.node, sx: PropTypes.object };
