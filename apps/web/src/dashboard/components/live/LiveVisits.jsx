import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded';
import { tinted } from '../../internals/severity';
import { filterChips, filterLine, matchesFilter } from '../../internals/liveVisits';
import { waitingPill } from '../../internals/livePage';
import LiveVisitRows from './LiveVisitRows';

// "Latest visits": one row per visit, newest first, with at most four plain
// filters that count visits (never tracker names), a sentence for the active
// filter, the pill new visits wait behind while the list is held, and one
// caption line under the list for what was set aside.

/**
 * @param {{
 *   rows: object[], caption: string | null, foot: string[], filter: string | null, onFilter: Function,
 *   waiting: number, onShowWaiting: Function, onHold: (holding: boolean) => void,
 *   openId: string | null, onToggle: Function, fresh: Set<string>, dots: boolean, now: number, ws: string, onNavigate: Function, emptyLimit: string | null
 * }} props
 */
export default function LiveVisits({ rows, caption, foot, filter, onFilter, waiting, onShowWaiting, onHold, emptyLimit, ...rowProps }) {
  const wide = useMediaQuery((t) => t.breakpoints.up('lg'), { noSsr: true });
  const chips = filterChips(rows, filter);
  const shown = rows.filter((v) => matchesFilter(v, filter));
  return (
    <Card
      variant="outlined"
      component="section"
      aria-label="Latest visits"
      onMouseEnter={() => onHold(true)}
      onMouseLeave={() => onHold(false)}
      sx={{ p: 0, gap: 0, overflow: 'clip' }}
    >
      <Box sx={{ px: 2, pt: 2, pb: 1.5 }}>
        <Typography variant="subtitle1" component="h3" sx={{ m: 0 }}>
          Latest visits
        </Typography>
        {caption && (
          <Typography variant="caption" component="p" sx={{ mt: 0.25, color: 'text.secondary', maxWidth: '110ch' }}>
            {caption}
          </Typography>
        )}
      </Box>
      <Stack direction="row" sx={{ flexWrap: 'wrap', alignItems: 'center', gap: 1, px: 2, pb: 1.5 }}>
        {chips.map((c) => (
          <Chip
            key={c.key ?? 'all'}
            label={`${c.label} · ${c.n}`}
            aria-pressed={filter === c.key}
            onClick={() => onFilter(c.key)}
            sx={{
              ...(c.sev ? tinted(c.sev) : {}),
              ...(filter === c.key ? { boxShadow: '0 0 0 1.5px currentColor' } : {}),
            }}
          />
        ))}
        {waiting > 0 && (
          <Chip
            icon={<ArrowUpwardRoundedIcon />}
            label={waitingPill(waiting)}
            color="primary"
            onClick={onShowWaiting}
            sx={{ ml: { sm: 'auto' } }}
          />
        )}
      </Stack>
      {filter && (
        <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, px: 2, pb: 1.5 }}>
          <Typography variant="body2">{filterLine(filter, rows)}</Typography>
          <IconButton size="small" aria-label="Remove filter" onClick={() => onFilter(null)} sx={{ border: 0 }}>
            <CloseRoundedIcon fontSize="small" />
          </IconButton>
        </Stack>
      )}
      <LiveVisitRows
        wide={wide}
        rows={shown}
        empty={emptyLimit ? `No visits like this in ${emptyLimit}.` : 'No real visits yet.'}
        {...rowProps}
      />
      {foot.length > 0 && (
        <Box sx={{ px: 2, py: 1.5, borderTop: '1px solid', borderColor: 'divider', bgcolor: 'background.inset' }}>
          {foot.map((line) => (
            <Typography key={line} variant="caption" component="p" sx={{ color: 'text.secondary' }}>
              {line}
            </Typography>
          ))}
        </Box>
      )}
    </Card>
  );
}

LiveVisits.propTypes = {
  caption: PropTypes.string,
  emptyLimit: PropTypes.string,
  filter: PropTypes.string,
  foot: PropTypes.arrayOf(PropTypes.string).isRequired,
  onFilter: PropTypes.func.isRequired,
  onHold: PropTypes.func.isRequired,
  onShowWaiting: PropTypes.func.isRequired,
  rows: PropTypes.array.isRequired,
  waiting: PropTypes.number.isRequired,
};
