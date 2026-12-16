import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { LOOK_C, cardSx } from '../../shared-theme/lookC';

/**
 * Nothing to show yet. The block owns the BOX; the room owns the sentence (polish-guard
 * rule 4): why it is empty and what happens next, in the room's own words.
 */
export default function EmptyState({ title, children, action }) {
  return (
    <Box data-block="empty" sx={{ ...cardSx, borderStyle: 'dashed', p: { xs: 3, md: 4 }, textAlign: 'center' }}>
      <Box component="h2" sx={{ m: 0, fontSize: LOOK_C.type.title, fontWeight: 650 }}>{title}</Box>
      {children && <Box component="p" sx={{ mt: 1, mb: 0, mx: 'auto', maxWidth: '60ch', fontSize: LOOK_C.type.body, color: 'text.secondary' }}>{children}</Box>}
      {action && (
        <Button variant="outlined" onClick={action.onClick} sx={{ mt: 2, minHeight: LOOK_C.tap, borderRadius: LOOK_C.radius.control }}>
          {action.label}
        </Button>
      )}
    </Box>
  );
}

EmptyState.propTypes = {
  title: PropTypes.node.isRequired,
  children: PropTypes.node,
  action: PropTypes.shape({ label: PropTypes.string.isRequired, onClick: PropTypes.func }),
};
