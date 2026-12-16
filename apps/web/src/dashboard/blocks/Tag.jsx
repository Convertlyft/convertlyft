import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import { C, LOOK_C } from '../../shared-theme/lookC';
import { SHELL } from '../../../../../packages/db/src/owner-words';

// What a finding asks of you. Words from the glossary (S7): Fix, Grow, Good news.
export const TAGS = {
  fix: { label: SHELL.fix, bg: C.fixTag, wash: C.fixWash, line: C.fixLine },
  grow: { label: SHELL.grow, bg: C.growTag, wash: C.growWash, line: C.growLine },
  good: { label: SHELL.goodNews, bg: C.goodTag, wash: C.goodWash, line: C.goodLine },
};

export default function Tag({ kind }) {
  const t = TAGS[kind];
  return (
    <Box
      component="span"
      sx={{
        flexShrink: 0, minWidth: LOOK_C.icon.tag, px: 1, py: 0.5, textAlign: 'center',
        borderRadius: LOOK_C.radius.tag, bgcolor: t.bg, color: C.tagInk,
        fontSize: LOOK_C.type.small, fontWeight: 650, lineHeight: 1.4,
      }}
    >
      {t.label}
    </Box>
  );
}

Tag.propTypes = { kind: PropTypes.oneOf(Object.keys(TAGS)).isRequired };
