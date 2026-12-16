import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tag, { TAGS } from './Tag';
import { LOOK_C } from '../../shared-theme/lookC';
import { SHELL } from '../../../../../packages/db/src/owner-words';

/**
 * One finding in a ranked list (layer 2): its tag, the lever with its counts, what's at
 * stake, and ONE action. The row is washed in its tag's colour; the button is the only press.
 */
export default function ToDoRow({ tag, title, detail, actionLabel = SHELL.showMe, onAction }) {
  const t = TAGS[tag];
  return (
    <Box
      data-block="todo-row"
      sx={{
        // Phone: tag and words on one line, the button under both at the card's full width. Computer: one line.
        display: 'grid', alignItems: 'center', columnGap: { xs: 1.5, md: 2 }, rowGap: 1, p: { xs: 1.5, md: 1.75 },
        gridTemplateColumns: { xs: 'auto minmax(0, 1fr)', sm: 'auto minmax(0, 1fr) auto' },
        bgcolor: t.wash, border: `${LOOK_C.line} solid`, borderColor: t.line, borderRadius: LOOK_C.radius.control,
      }}
    >
      <Tag kind={tag} />
      <Box sx={{ minWidth: 0 }}>
        <Box sx={{ fontSize: LOOK_C.type.body, fontWeight: 600, color: 'text.primary', overflowWrap: 'anywhere' }}>{title}</Box>
        {detail && <Box sx={{ mt: 0.25, fontSize: LOOK_C.type.small, color: 'text.secondary', overflowWrap: 'anywhere' }}>{detail}</Box>}
      </Box>
      <Button
        variant="outlined"
        onClick={onAction}
        // Owner phone bug 10-20: a nowrap label in the words column ran past the card; the label wraps, the button never outgrows it.
        sx={{
          gridColumn: { xs: '1 / -1', sm: 'auto' }, justifySelf: { xs: 'stretch', sm: 'start' }, minWidth: 0, maxWidth: '100%',
          minHeight: LOOK_C.tap, borderRadius: LOOK_C.radius.control, bgcolor: 'background.paper', overflowWrap: 'anywhere',
        }}
      >
        {actionLabel}
      </Button>
    </Box>
  );
}

ToDoRow.propTypes = {
  tag: PropTypes.oneOf(Object.keys(TAGS)).isRequired,
  title: PropTypes.node.isRequired,
  detail: PropTypes.node,
  actionLabel: PropTypes.string,
  onAction: PropTypes.func,
};
