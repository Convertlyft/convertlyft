import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import LightbulbOutlinedIcon from '@mui/icons-material/LightbulbOutlined';
import { C, LOOK_C } from '../../shared-theme/lookC';

/**
 * Layer 1 of every room (Look C): the answer, as one plain sentence in a soft blue band.
 * Rooms pass the sentence; a path or a figure inside it goes in <Box component="strong">,
 * which this band colours as a link-blue emphasis.
 */
export default function AnswerBanner({ children, block = 'answer' }) {
  return (
    <Box
      data-block={block}
      sx={{
        display: 'flex', alignItems: 'center', gap: { xs: 1.5, md: 2 },
        px: { xs: 2, md: 2.5 }, py: { xs: 1.5, md: 2 },
        bgcolor: C.answerWash, border: `${LOOK_C.line} solid`, borderColor: C.answerLine,
        borderRadius: LOOK_C.radius.card,
      }}
    >
      <Box
        aria-hidden="true"
        sx={{
          flexShrink: 0, width: LOOK_C.icon.banner, height: LOOK_C.icon.banner, borderRadius: LOOK_C.radius.pill,
          display: 'grid', placeItems: 'center', bgcolor: 'primary.main', color: 'primary.contrastText',
        }}
      >
        <LightbulbOutlinedIcon fontSize="small" />
      </Box>
      <Box
        component="p"
        sx={{
          m: 0, fontSize: LOOK_C.type.answer, fontWeight: 600, lineHeight: 1.35, color: 'text.primary',
          textWrap: 'balance', '& strong': { color: 'primary.main', fontWeight: 650 },
        }}
      >
        {children}
      </Box>
    </Box>
  );
}

// `block`: a band that is not the room's own answer (a fact from another room) says so, so a room keeps ONE answer.
AnswerBanner.propTypes = { children: PropTypes.node.isRequired, block: PropTypes.oneOf(['answer', 'band', 'answer-loading']) };
