import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { fullNumber } from '../../internals/homeFormat';

// THE QUICK VIEWS (Sessions redesign, brief change 2): All visits, Sale or lead,
// Page errors, Clicks that did nothing — each with its RANGE count, one click to
// pick. A row of tabs on a computer; a 2×2 grid on a phone, so every view and
// every digit of its count is in sight without a sideways scroll (critic r1).
// The dot carries the colour, the label says it.
export default function SessionsViews({ tabs, value, onChange, titles }) {
  return (
    <Box
      role="tablist"
      aria-label="Quick views"
      sx={{
        display: { xs: 'grid', sm: 'flex' },
        gridTemplateColumns: '1fr 1fr',
        gap: { xs: 1, sm: 0 },
        borderBottom: { xs: 0, sm: '1px solid' },
        borderColor: { sm: 'divider' },
        width: '100%',
      }}
    >
      {tabs.map((t) => {
        const on = t.key === value;
        return (
          <ButtonBase
            key={t.key}
            role="tab"
            aria-selected={on}
            title={titles?.[t.key] ?? undefined}
            onClick={() => onChange(t.key)}
            sx={{
              display: 'flex',
              alignItems: { xs: 'flex-start', sm: 'baseline' },
              flexDirection: { xs: 'column', sm: 'row' },
              justifyContent: 'flex-start',
              textAlign: 'left',
              gap: { xs: 0.25, sm: 1 },
              px: 1.5,
              py: { xs: 1, sm: 1.25 },
              minHeight: { xs: 56, sm: 'auto' },
              borderRadius: { xs: 1, sm: 0 },
              border: { xs: '1px solid', sm: 0 },
              borderColor: 'divider',
              borderBottom: '2px solid',
              borderBottomColor: on ? 'primary.main' : { xs: 'divider', sm: 'transparent' },
              bgcolor: { xs: on ? 'action.selected' : 'transparent', sm: 'transparent' },
              mb: { sm: '-1px' },
            }}
          >
            <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
              {t.sev && (
                <Box component="span" aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: SEVERITIES[t.sev].ink, flexShrink: 0 }} />
              )}
              <Typography component="span" variant="body2" sx={{ color: 'text.primary', fontWeight: on ? 600 : 400 }}>
                {t.label}
              </Typography>
            </Box>
            <Typography component="span" variant="caption" sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums', fontSize: { sm: '0.875rem' } }}>
              {fullNumber(t.n)}
            </Typography>
          </ButtonBase>
        );
      })}
    </Box>
  );
}

SessionsViews.propTypes = {
  onChange: PropTypes.func.isRequired,
  tabs: PropTypes.arrayOf(PropTypes.shape({ key: PropTypes.string, label: PropTypes.string, n: PropTypes.number, sev: PropTypes.string })).isRequired,
  titles: PropTypes.object,
  value: PropTypes.string.isRequired,
};
