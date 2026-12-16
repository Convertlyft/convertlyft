import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

/**
 * "There is nothing here, and here is why."
 *
 * THE WORDING IS THE CALLER'S, ALWAYS. Every grid in this app writes its own
 * empty line, and those lines are the product: "Nothing measured on this site
 * yet", "No rank check has been run yet", "we have no reading past the depth we
 * paid for". They differ because the reasons differ, and a component that
 * replaced them with one generic sentence would delete the honesty. So this
 * takes `children` and renders them — it owns the BOX, not the sentence.
 *
 * What the box buys: the same dashed frame and rhythm on every surface, so a
 * reader learns the shape once and knows immediately that the surface is
 * working and simply has nothing to report. A bare paragraph floating in white
 * space reads like a page that failed to finish rendering.
 *
 * Deliberately plain — no illustration, no icon, no cheerful colour. An empty
 * state here usually means a real limit on what the product can see, and
 * dressing that up would make the limit less visible, which is the one thing
 * this app does not do.
 */
export default function EmptyState({ children, action, align = 'center' }) {
  return (
    <Box
      sx={{
        border: '1px dashed',
        borderColor: 'divider',
        borderRadius: 1,
        px: 3,
        py: 4,
        width: '100%',
      }}
    >
      <Stack spacing={1.5} sx={{ alignItems: align === 'center' ? 'center' : 'flex-start' }}>
        <Typography
          variant="body2"
          sx={{ color: 'text.secondary', textAlign: align, maxWidth: '62ch' }}
        >
          {children}
        </Typography>
        {action}
      </Stack>
    </Box>
  );
}

EmptyState.propTypes = {
  action: PropTypes.node,
  align: PropTypes.oneOf(['center', 'left']),
  children: PropTypes.node.isRequired,
};
