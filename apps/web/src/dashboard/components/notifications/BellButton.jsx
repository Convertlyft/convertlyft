import * as React from 'react';
import PropTypes from 'prop-types';
import Badge from '@mui/material/Badge';
import IconButton from '@mui/material/IconButton';
import NotificationsNoneRounded from '@mui/icons-material/NotificationsNoneRounded';
import { bellAria } from '../../internals/notifications-logic';

/**
 * #7 — the bell in the header, left of the account controls. The count is NEUTRAL: red means the site
 * is broken (voice.md), and a job that did not finish is ours, so it gets a text label in the list and
 * never a red badge here. Capped at "9+" by the Badge's own `max`.
 */
const BellButton = React.forwardRef(function BellButton({ unread, onClick, expanded = false }, ref) {
  return (
    <IconButton
      ref={ref}
      size="small"
      onClick={onClick}
      aria-label={bellAria(unread)}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      sx={{ minWidth: 44, minHeight: 44 }}
    >
      <Badge
        badgeContent={Number(unread) || 0}
        max={9}
        color="default"
        sx={{ '& .MuiBadge-badge': { bgcolor: 'text.secondary', color: 'background.paper', fontWeight: 600 } }}
      >
        <NotificationsNoneRounded fontSize="small" />
      </Badge>
    </IconButton>
  );
});

BellButton.propTypes = {
  unread: PropTypes.number,
  onClick: PropTypes.func,
  expanded: PropTypes.bool,
};

export default BellButton;
