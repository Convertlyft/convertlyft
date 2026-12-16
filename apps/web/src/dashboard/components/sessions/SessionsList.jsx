import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import ShoppingCartOutlinedIcon from '@mui/icons-material/ShoppingCartOutlined';
import { tinted } from '../../internals/severity';
import { rowFacts, rowMarks, rowTime } from '../../internals/sessionsPage';

// THE LIST OF VISITS (Sessions redesign, brief change 3): two-line rows instead
// of an 8-column table — time, entry → exit and one mark per fault, then the
// facts in plain words; a round play button when there is a replay. On a phone
// the same row stacks into a card. Selected: the action.selected wash and a
// primary bar on the left. Rows come 50 at a time, from the server.

// CVL-580: the whole path, wrapped (it ended in "…" at the row's width; the title held the rest).
const WRAP = { minWidth: 0, overflowWrap: 'anywhere' };

function Marks({ marks }) {
  if (!marks.length) return null;
  const shown = marks.slice(0, 2);
  return (
    <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
      {shown.map((m) => <Chip key={m.label} size="small" label={m.label} title={m.title ?? undefined} sx={tinted(m.sev)} />)}
      {marks.length > 2 && <Chip size="small" label={`+${marks.length - 2}`} title={marks.slice(2).map((m) => m.label).join(', ')} />}
    </Stack>
  );
}

Marks.propTypes = { marks: PropTypes.array.isRequired };

function Where({ row }) {
  if (row.checkoutOnly) {
    return (
      <Box component="span" title={row.entryPath ?? ''} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        <ShoppingCartOutlinedIcon sx={{ fontSize: 16, color: 'text.secondary' }} />
        Checkout
      </Box>
    );
  }
  const exit = row.exitPath && row.exitPath !== row.entryPath ? ` → ${row.exitPath}` : '';
  return <Box component="span" title={`${row.entryPath ?? ''}${exit}`} sx={{ ...WRAP, display: 'block' }}>{`${row.entryPath ?? '(no page)'}${exit}`}</Box>;
}

Where.propTypes = { row: PropTypes.object.isRequired };

function Row({ row, selected, onSelect, onReplay, saleTitle, withYear, phone }) {
  const marks = rowMarks(row, saleTitle);
  if (row.checkoutOnly) marks.push({ label: 'Checkout only', sev: 'info', title: 'Your store’s checkout reports as its own visit.' });
  const earlier = row.earlierVisit;
  return (
    <Box
      component="li"
      data-visit={row.id}
      aria-current={selected ? 'true' : undefined}
      sx={{
        display: 'flex',
        alignItems: 'stretch',
        borderTop: '1px solid',
        borderColor: 'divider',
        bgcolor: selected ? 'action.selected' : 'transparent',
        boxShadow: selected ? (t) => `inset 3px 0 0 ${(t.vars ?? t).palette.primary.main}` : 'none',
      }}
    >
      <ButtonBase
        data-kbd-item="" // L9: j / k move through the visits; Enter opens one
        onClick={() => onSelect(row.id)}
        aria-label={`Open the visit of ${rowTime(row.startedAt, withYear)}`}
        sx={{ flex: 1, minWidth: 0, display: 'block', textAlign: 'left', px: 1.5, py: phone ? 1.25 : 1, '&:hover': { bgcolor: 'action.hover' } }}
      >
        {phone ? (
          <>
            <Typography variant="body2" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{rowTime(row.startedAt, withYear)}</Typography>
            <Typography variant="body2" component="div" sx={{ display: 'flex', minWidth: 0 }}><Where row={row} /></Typography>
            <Typography variant="caption" component="div" data-facts sx={{ color: 'text.secondary' }}>{rowFacts(row)}</Typography>
            {marks.length > 0 && <Box sx={{ mt: 0.5 }}><Marks marks={marks} /></Box>}
          </>
        ) : (
          <>
            <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', minWidth: 0 }}>
              <Typography variant="body2" sx={{ width: 108, flexShrink: 0, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{rowTime(row.startedAt, withYear)}</Typography>
              <Typography variant="body2" component="div" sx={{ flex: 1, display: 'flex', minWidth: 0 }}><Where row={row} /></Typography>
              <Marks marks={marks} />
            </Stack>
            <Typography variant="caption" component="div" data-facts sx={{ color: 'text.secondary', ...WRAP }}>{rowFacts(row)}</Typography>
          </>
        )}
      </ButtonBase>
      <Stack sx={{ justifyContent: 'center', alignItems: 'flex-end', pr: 1, gap: 0.5, flexShrink: 0 }}>
        {row.hasReplay ? (
          <IconButton size="small" aria-label="Watch the replay of this visit" onClick={() => onReplay(row.id)} sx={{ width: 28, height: 28, border: '1px solid', borderColor: 'divider' }}>
            <PlayArrowRoundedIcon fontSize="small" />
          </IconButton>
        ) : !earlier && <Box sx={{ width: 28 }} />}
        {earlier && (
          <Button size="small" onClick={() => onSelect(earlier.id)} sx={{ whiteSpace: 'nowrap', minWidth: 0, px: 0.75 }}>
            Earlier visit {earlier.startedAt.slice(11, 16)} →
          </Button>
        )}
      </Stack>
    </Box>
  );
}

Row.propTypes = {
  onReplay: PropTypes.func.isRequired,
  onSelect: PropTypes.func.isRequired,
  phone: PropTypes.bool,
  row: PropTypes.object.isRequired,
  saleTitle: PropTypes.string,
  selected: PropTypes.bool,
  withYear: PropTypes.bool,
};

export default function SessionsList({ rows, selectedId, onSelect, onReplay, header, more, complete, moreLabel, saleTitle, withYear, phone, dim }) {
  return (
    <Card variant="outlined" sx={{ p: 0, width: '100%', opacity: dim ? 0.5 : 1 }} aria-busy={dim || undefined}>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', px: 1.5, py: 1 }}>{header}</Typography>
      <Box component="ul" aria-label="Visits" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {rows.map((r) => (
          <Row key={r.id} row={r} selected={r.id === selectedId} onSelect={onSelect} onReplay={onReplay} saleTitle={saleTitle} withYear={withYear} phone={phone} />
        ))}
      </Box>
      <Stack spacing={1} sx={{ alignItems: 'center', py: 1.5, px: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
        {complete ? (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>That’s every visit that matches.</Typography>
        ) : (
          <>
            <Button variant="outlined" size="small" onClick={more.load} disabled={more.loading} fullWidth={phone}>
              {more.loading ? 'Loading…' : moreLabel}
            </Button>
            {more.error && <Typography variant="caption" sx={{ color: 'text.secondary' }}>Couldn’t load more visits. Try again.</Typography>}
          </>
        )}
      </Stack>
    </Card>
  );
}

SessionsList.propTypes = {
  complete: PropTypes.bool,
  dim: PropTypes.bool,
  header: PropTypes.string.isRequired,
  more: PropTypes.shape({ error: PropTypes.bool, load: PropTypes.func, loading: PropTypes.bool }).isRequired,
  moreLabel: PropTypes.string,
  onReplay: PropTypes.func.isRequired,
  onSelect: PropTypes.func.isRequired,
  phone: PropTypes.bool,
  rows: PropTypes.array.isRequired,
  saleTitle: PropTypes.string,
  selectedId: PropTypes.string,
  withYear: PropTypes.bool,
};
