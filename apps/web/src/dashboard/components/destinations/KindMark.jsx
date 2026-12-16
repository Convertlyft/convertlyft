import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import MailOutlineRoundedIcon from '@mui/icons-material/MailOutlineRounded';
import TagRoundedIcon from '@mui/icons-material/TagRounded';
import TelegramIcon from '@mui/icons-material/Telegram';
import WebhookRoundedIcon from '@mui/icons-material/WebhookRounded';

const ICON = {
  email: MailOutlineRoundedIcon,
  slack: TagRoundedIcon,
  telegram: TelegramIcon,
  webhook: WebhookRoundedIcon,
};

/** Each kind's mark on a neutral tile, the same at every size it is drawn. */
export default function KindMark({ kind, size = 32 }) {
  const Icon = ICON[kind] ?? WebhookRoundedIcon;
  return (
    <Box
      aria-hidden
      sx={{
        width: size,
        height: size,
        flex: 'none',
        display: 'grid',
        placeItems: 'center',
        borderRadius: 1,
        bgcolor: 'action.hover',
        color: 'text.secondary',
      }}
    >
      <Icon sx={{ fontSize: Math.round(size * 0.6) }} />
    </Box>
  );
}

KindMark.propTypes = { kind: PropTypes.string, size: PropTypes.number };
