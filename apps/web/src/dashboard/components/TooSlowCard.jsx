import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';

// CVL-388 QA-012: a room whose read was refused for time (the site is too busy for the range). Its one way out is
// [removed when published: a note that named a real site or a private business detail]
// date picker is behind the menu, so the card carries the action). None when the range already is one day.
// CVL-582 S17c: a refusal that brings its own sentence (`read.line`: a range over archived months) is said in its words.
export default function TooSlowCard({ line, read, rangeKey, onRangeChange, sx }) {
  const oneDay = rangeKey === 'yesterday' || rangeKey === 'today';
  return (
    <Card variant="outlined" role="status" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, p: { xs: 2, sm: 2.5 }, ...sx }}>
      <Typography variant="body2" sx={{ maxWidth: '72ch' }}>{read?.line ?? line}</Typography>
      {!oneDay && onRangeChange ? (
        <Button size="small" variant="contained" onClick={() => onRangeChange('yesterday')} sx={{ alignSelf: 'flex-start', minHeight: { xs: 44, sm: 0 } }}>
          Show yesterday
        </Button>
      ) : null}
    </Card>
  );
}

TooSlowCard.propTypes = {
  line: PropTypes.string.isRequired,
  onRangeChange: PropTypes.func,
  read: PropTypes.object,
  rangeKey: PropTypes.string,
  sx: PropTypes.object,
};
