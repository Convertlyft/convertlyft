import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { LOOK_C } from '../../shared-theme/lookC';
import { SHELL } from '../../../../../packages/db/src/owner-words';

/**
 * One item opened (layer 3): a panel from the right on a computer, a sheet from the bottom
 * on a phone. The page under it stays where it was; Escape and the close button shut it.
 */
export default function DetailPanel({ open, title, onClose, children }) {
  const phone = useMediaQuery(useTheme().breakpoints.down('md'), { noSsr: true });
  const titleId = React.useId(); // CVL-388 S7-1 (axe aria-dialog-name): the dialog is named by its heading
  return (
    <Drawer
      anchor={phone ? 'bottom' : 'right'}
      open={open}
      onClose={onClose}
      slotProps={{
        paper: {
          'data-block': 'detail',
          'aria-labelledby': titleId,
          sx: phone
            ? { maxHeight: '85vh', borderTopLeftRadius: LOOK_C.radius.card, borderTopRightRadius: LOOK_C.radius.card }
            : { width: { md: '45vw', lg: '38vw' } },
        },
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: { xs: 2, md: 3 }, py: 1.5, borderBottom: `${LOOK_C.line} solid`, borderColor: 'divider' }}>
        <Box component="h2" id={titleId} sx={{ m: 0, flex: 1, fontSize: LOOK_C.type.title, fontWeight: 650 }}>{title}</Box>
        <IconButton aria-label={SHELL.close} onClick={onClose} sx={{ width: LOOK_C.tap, height: LOOK_C.tap }}>
          <CloseRoundedIcon />
        </IconButton>
      </Box>
      <Box sx={{ p: { xs: 2, md: 3 }, overflowY: 'auto' }}>{children}</Box>
    </Drawer>
  );
}

DetailPanel.propTypes = { open: PropTypes.bool.isRequired, title: PropTypes.node.isRequired, onClose: PropTypes.func.isRequired, children: PropTypes.node };
