import PropTypes from 'prop-types';
import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';

/**
 * Opened from a finding, the bar above the player (Replays redesign, brief
 * change 3): where the owner came from, the finding as it is written, and its
 * other recordings, ‹ 1 of 3 ›, without going back. Built from /insights, which
 * What to do already reads.
 */
const full = (n) => Number(n).toLocaleString('en-US');

export default function ReplayContext({ ctx, onStep }) {
  const step = (dir, id) => (
    <Tooltip title={id ? `Recording ${full(ctx.pos + dir)} of ${full(ctx.total)}` : ''}>
      <span>
        <IconButton
          size="small"
          aria-label={dir < 0 ? 'Previous recording' : 'Next recording'}
          disabled={!id}
          onClick={() => onStep(id)}
          sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '8px', width: { xs: 44, sm: 36 }, height: { xs: 44, sm: 36 } }}
        >
          {dir < 0 ? <ChevronLeftRoundedIcon /> : <ChevronRightRoundedIcon />}
        </IconButton>
      </span>
    </Tooltip>
  );
  return (
    <Card
      variant="outlined"
      component="section"
      aria-label="Opened from What to do"
      sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px 16px', py: 1.25, pl: { xs: 2, sm: 2.5 }, pr: 1.5 }}
    >
      <Box sx={{ display: { xs: 'block', sm: 'flex' }, alignItems: 'baseline', gap: 1.5, flex: '1 1 auto', minWidth: 0 }}>
        <Typography
          component="span"
          variant="caption"
          sx={{ display: { xs: 'block', sm: 'inline' }, mb: { xs: 0.25, sm: 0 }, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'text.secondary', whiteSpace: 'nowrap' }}
        >
          From What to do
        </Typography>
        <Typography component="span" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{ctx.title}</Typography>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, width: { xs: '100%', sm: 'auto' }, justifyContent: 'flex-end' }}>
        <Typography variant="caption" sx={{ color: 'text.secondary', mr: { xs: 'auto', sm: 0.5 } }}>
          Recording {full(ctx.pos)} of {full(ctx.total)}
        </Typography>
        {step(-1, ctx.prev)}
        {step(1, ctx.next)}
      </Box>
    </Card>
  );
}

ReplayContext.propTypes = { ctx: PropTypes.object.isRequired, onStep: PropTypes.func.isRequired };
