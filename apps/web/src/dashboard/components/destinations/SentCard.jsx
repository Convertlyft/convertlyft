import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CancelRoundedIcon from '@mui/icons-material/CancelRounded';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import RemoveCircleOutlineRoundedIcon from '@mui/icons-material/RemoveCircleOutlineRounded';
import ScienceOutlinedIcon from '@mui/icons-material/ScienceOutlined';
import { tinted } from '../../internals/severity';
import {
  FILTERS,
  RESULT,
  entryLink,
  entryMessage,
  entryWhen,
  filterEntries,
  fmtDay,
  fmtFull,
  fmtWhen,
  midCut,
  resultOf,
} from '../../internals/destinations-view';

const RESULT_ICON = {
  delivered: CheckCircleRoundedIcon,
  failed: CancelRoundedIcon,
  held: PauseRoundedIcon,
  other: RemoveCircleOutlineRoundedIcon,
  test: ScienceOutlinedIcon,
};
const COLUMNS = 'minmax(150px, 18fr) minmax(0, 18fr) minmax(0, 50fr) 130px';

function ResultChip({ result }) {
  const r = RESULT[result];
  const Icon = RESULT_ICON[result];
  return r.outlined ? (
    <Chip size="small" variant="outlined" icon={<Icon />} label={r.label} />
  ) : (
    <Chip size="small" icon={<Icon />} label={r.label} sx={tinted(r.sev)} />
  );
}
ResultChip.propTypes = { result: PropTypes.string.isRequired };

function Title({ text, max }) {
  return (
    <Typography component="span" variant="body2" title={text} sx={{ overflowWrap: 'anywhere' }}>
      {midCut(text, max)}
    </Typography>
  );
}
Title.propTypes = { max: PropTypes.number, text: PropTypes.string };

function Entry({ entry, ws }) {
  const [open, setOpen] = React.useState(false);
  const result = resultOf(entry);
  const many = entry.kind === 'group' && entry.count > 1;
  const link = many ? null : entryLink(entry, ws);
  const why = result === 'delivered' || result === 'test' ? null : entry.because;
  return (
    <Box
      sx={{
        display: 'grid',
        columnGap: 2,
        rowGap: 0.5,
        py: 1.25,
        borderTop: 1,
        borderColor: 'divider',
        alignItems: 'baseline',
        gridTemplateColumns: { xs: 'minmax(0, 1fr) auto', md: COLUMNS },
        gridTemplateAreas: {
          xs: '"when res" "place place" "msg msg" "why why" "list list"',
          md: '"when place msg res" ". . why why" ". . list list"',
        },
      }}
    >
      <Typography variant="body2" title={`${fmtFull(entry.first_at)}${entry.first_at !== entry.last_at ? ` – ${fmtFull(entry.last_at)}` : ''}`} sx={{ gridArea: 'when', color: 'text.secondary' }}>
        {entryWhen(entry)}
      </Typography>
      <Typography variant="body2" sx={{ gridArea: 'place', minWidth: 0, overflowWrap: 'anywhere' }}>{entry.destination_label}</Typography>
      <Box sx={{ gridArea: 'msg', minWidth: 0, display: 'flex', flexWrap: 'wrap', columnGap: 1.5, alignItems: 'baseline' }}>
        {many ? (
          <Typography component="span" variant="body2">{entryMessage(entry)}</Typography>
        ) : (
          <Title text={entryMessage(entry)} max={52} />
        )}
        {many && (
          <Link component="button" type="button" variant="body2" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide them' : 'Show them'}
          </Link>
        )}
        {link && (
          <Link href={link.href} variant="body2" sx={{ whiteSpace: 'nowrap' }}>{link.label}</Link>
        )}
      </Box>
      <Box sx={{ gridArea: 'res', justifySelf: 'end' }}>
        <ResultChip result={result} />
      </Box>
      {why && (
        <Typography variant="body2" sx={{ gridArea: 'why', color: 'text.secondary' }}>{why}</Typography>
      )}
      {many && open && (
        <Box component="ul" sx={{ gridArea: 'list', m: 0, pl: 2.5 }}>
          {entry.items.map((item, i) => {
            const itemLink = entryLink(item, ws);
            return (
              <Typography component="li" variant="body2" key={`${item.at}-${i}`} sx={{ py: 0.25 }}>
                <Box component="span" sx={{ color: 'text.secondary', mr: 1 }}>{fmtWhen(item.at)}</Box>
                <Title text={item.title ?? 'A message whose title is no longer stored'} max={72} />
                {itemLink && (
                  <Link href={itemLink.href} variant="body2" sx={{ ml: 1 }}>{itemLink.label}</Link>
                )}
              </Typography>
            );
          })}
          {entry.count > entry.items.length && (
            <Typography component="li" variant="caption" sx={{ color: 'text.secondary', listStyle: 'none' }}>
              The newest {entry.items.length} of {entry.count.toLocaleString('en-US')}.
            </Typography>
          )}
        </Box>
      )}
    </Box>
  );
}
Entry.propTypes = { entry: PropTypes.object.isRequired, ws: PropTypes.string };

/**
 * WHAT WAS SENT (app audit 2026-09-30): each delivery and each test on its own line,
 * everything else folded per place, result, reason and day by the server, with the
 * reason said once. Filters by result and by place. Seven days a page; "Show older"
 * reads the seven before.
 */
const SentCard = React.forwardRef(function SentCard(
  { entries, page, places, place, onPlace, onOlder, olderBusy, ws },
  ref,
) {
  const [filter, setFilter] = React.useState('all');
  const shown = filterEntries(entries, filter, place);
  return (
    <Card ref={ref} variant="outlined" component="section" aria-labelledby="sent-h">
      <CardContent>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} sx={{ justifyContent: 'space-between', alignItems: { md: 'center' } }}>
          <Typography id="sent-h" component="h3" variant="subtitle1">What was sent</Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' }, minWidth: 0 }}>
            <Stack role="group" aria-label="Show" direction="row" spacing={0.75} sx={{ overflowX: 'auto', pb: { xs: 0.5, md: 0 } }}>
              {FILTERS.map(([key, label]) => (
                <Chip
                  key={key}
                  label={label}
                  size="small"
                  clickable
                  aria-pressed={filter === key}
                  color={filter === key ? 'primary' : 'default'}
                  variant={filter === key ? 'filled' : 'outlined'}
                  onClick={() => setFilter(key)}
                />
              ))}
            </Stack>
            {places.length >= 2 && (
              <Select
                size="small"
                value={place}
                onChange={(e) => onPlace(e.target.value)}
                SelectDisplayProps={{ 'aria-label': 'Place' }}
                sx={{ minWidth: 160, width: { xs: '100%', sm: 'auto' } }}
              >
                <MenuItem value="all">All places</MenuItem>
                {places.map((p) => (
                  <MenuItem key={p.id} value={p.id}>{p.label}</MenuItem>
                ))}
              </Select>
            )}
          </Stack>
        </Stack>
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
          Newest first. Times are in your time zone.
        </Typography>
        <Box sx={{ mt: 1 }}>
          <Box aria-hidden sx={{ display: { xs: 'none', md: 'grid' }, gridTemplateColumns: COLUMNS, columnGap: 2, pb: 0.5 }}>
            {['When', 'Place', 'Message', 'Result'].map((h) => (
              <Typography key={h} variant="caption" sx={{ color: 'text.secondary', fontWeight: 600, justifySelf: h === 'Result' ? 'end' : 'start' }}>{h}</Typography>
            ))}
          </Box>
          {shown.length ? (
            shown.map((e) => <Entry key={e.key} entry={e} ws={ws} />)
          ) : (
            <Typography variant="body2" sx={{ color: 'text.secondary', py: 2, borderTop: 1, borderColor: 'divider' }}>
              Nothing here with these filters.
            </Typography>
          )}
        </Box>
        {page && (
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center', justifyContent: 'space-between', pt: 1.5, borderTop: 1, borderColor: 'divider' }}>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Showing {fmtDay(page.from)} – {fmtDay(page.newest ?? new Date().toISOString())}
            </Typography>
            {page.has_older && (
              <Button size="small" variant="outlined" disabled={olderBusy} onClick={onOlder}>
                Show older
              </Button>
            )}
          </Stack>
        )}
      </CardContent>
    </Card>
  );
});

SentCard.propTypes = {
  entries: PropTypes.array.isRequired,
  olderBusy: PropTypes.bool,
  onOlder: PropTypes.func.isRequired,
  onPlace: PropTypes.func.isRequired,
  page: PropTypes.object,
  place: PropTypes.string.isRequired,
  places: PropTypes.array.isRequired,
  ws: PropTypes.string,
};

export default SentCard;
