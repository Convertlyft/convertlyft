import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import CancelRoundedIcon from '@mui/icons-material/CancelRounded';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import ScheduleRoundedIcon from '@mui/icons-material/ScheduleRounded';
import ToggleOffOutlinedIcon from '@mui/icons-material/ToggleOffOutlined';
import { SEVERITIES, tinted } from '../../internals/severity';
import { rowTarget, thresholdCopy, thresholdsOf } from '../../internals/destinations-logic';
import { STATUS, placeStatus, retryLine, testResultLine, weekCaption, weekCounts } from '../../internals/destinations-view';
import KindMark from './KindMark';

const STATUS_ICON = {
  failing: CancelRoundedIcon,
  limit: PauseRoundedIcon,
  working: CheckCircleRoundedIcon,
  waiting: ScheduleRoundedIcon,
  off: ToggleOffOutlinedIcon,
};
const COUNT_ICON = { check: CheckCircleRoundedIcon, pause: PauseRoundedIcon, cross: CancelRoundedIcon };
const ink = (tone) => (tone && tone !== 'muted' ? SEVERITIES[tone].ink : 'text.secondary');

/** A status chip is always an icon and a word, never colour alone. */
export function StatusChip({ status }) {
  const s = STATUS[status];
  const Icon = STATUS_ICON[status];
  return s.outlined ? (
    <Chip size="small" variant="outlined" icon={<Icon />} label={s.label} />
  ) : (
    <Chip size="small" icon={<Icon />} label={s.label} sx={tinted(s.sev)} />
  );
}
StatusChip.propTypes = { status: PropTypes.string.isRequired };

/**
 * One place under "Where to-dos go" (app audit 2026-09-30): Place | Sends | Last 7
 * days | Status | actions at a desk, and a block at 390. A failing place explains
 * itself in its own row: the transport's sentence, then the retry limit and what to
 * do. A read-only member sees the same row with no control in it.
 */
export default function PlaceRow({ row, rules, canChange, test, note, onThreshold, onEnabled, onTest, onSee, onRemove }) {
  const [menu, setMenu] = React.useState(null);
  const status = placeStatus(row);
  const target = rowTarget(row);
  const caption = weekCaption(row);
  const testLine = testResultLine(test);
  const failing = status === 'failing' && row.week?.latest_failure;
  const saved = thresholdCopy(rules, row.severity_threshold);

  return (
    <Box
      sx={{
        display: 'grid',
        columnGap: 2,
        rowGap: 1,
        alignItems: 'start',
        py: 1.75,
        borderTop: 1,
        borderColor: 'divider',
        // The same columns as the card's head row (PlacesCard), so they line up.
        gridTemplateColumns: { xs: 'minmax(0, 1fr) auto', md: 'minmax(0, 30fr) minmax(180px, 16fr) minmax(0, 30fr) minmax(0, 12fr) 210px' },
        gridTemplateAreas: {
          xs: '"place status" "sends sends" "last last" "why why" "acts acts"',
          md: '"place sends last status acts" "why why why why why"',
        },
      }}
    >
      <Stack direction="row" spacing={1.25} sx={{ gridArea: 'place', minWidth: 0, alignItems: 'flex-start' }}>
        <KindMark kind={row.kind} />
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{row.label}</Typography>
          {target && target !== row.label && (
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', overflowWrap: 'anywhere' }} title="Shown as address and path only, never the part after ?">
              {target}
            </Typography>
          )}
        </Box>
      </Stack>

      <Box sx={{ gridArea: 'sends', minWidth: 0 }}>
        {canChange ? (
          <Select
            size="small"
            value={row.severity_threshold}
            disabled={note?.kind === 'saving'}
            onChange={(e) => onThreshold(row, e.target.value)}
            SelectDisplayProps={{ 'aria-label': `What ${row.label} gets` }}
            sx={{ width: '100%' }}
          >
            {thresholdsOf(rules).map((t) => (
              <MenuItem key={t.key} value={t.key}>{t.label}</MenuItem>
            ))}
          </Select>
        ) : (
          <Typography variant="body2">{saved?.label ?? ''}</Typography>
        )}
        {note && (
          <Typography role="status" variant="caption" sx={{ display: 'block', mt: 0.5, color: note.kind === 'bad' ? SEVERITIES.broken.ink : 'text.secondary' }}>
            {note.text}
          </Typography>
        )}
      </Box>

      <Box sx={{ gridArea: 'last', minWidth: 0 }}>
        <Stack direction="row" sx={{ flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.25 }}>
          {weekCounts(row).map((c) => {
            const Icon = COUNT_ICON[c.icon];
            return (
              <Typography key={c.text} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: ink(c.tone), whiteSpace: 'nowrap' }}>
                {Icon && <Icon aria-hidden sx={{ fontSize: 15 }} />}
                {c.text}
              </Typography>
            );
          })}
        </Stack>
        {caption && (
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{caption}</Typography>
        )}
        {testLine && (
          <Typography variant="caption" sx={{ display: 'block', color: ink(testLine.tone) }}>{testLine.text}</Typography>
        )}
      </Box>

      <Box sx={{ gridArea: 'status', justifySelf: { xs: 'end', md: 'start' } }}>
        <StatusChip status={status} />
      </Box>

      {canChange && (
        <Stack
          direction="row"
          spacing={0.5}
          sx={{ gridArea: 'acts', alignItems: 'center', justifyContent: { xs: 'space-between', md: 'flex-end' } }}
        >
          <Button size="small" disabled={test?.phase === 'sending'} onClick={() => onTest(row)} sx={{ whiteSpace: 'nowrap' }}>
            Send a test
          </Button>
          <Stack direction="row" sx={{ alignItems: 'center' }}>
            <Switch
              size="small"
              checked={Boolean(row.enabled)}
              onChange={(e) => onEnabled(row, e.target.checked)}
              slotProps={{ input: { 'aria-label': `Send to ${row.label}` } }}
            />
            <Typography variant="caption" sx={{ color: 'text.secondary', minWidth: 22 }} aria-hidden>
              {row.enabled ? 'On' : 'Off'}
            </Typography>
            <IconButton size="small" aria-label={`More for ${row.label}`} aria-haspopup="menu" onClick={(e) => setMenu(e.currentTarget)}>
              <MoreHorizRoundedIcon fontSize="small" />
            </IconButton>
          </Stack>
          <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
            <MenuItem onClick={() => { setMenu(null); onSee(row); }}>See what it got</MenuItem>
            <MenuItem onClick={() => { setMenu(null); onRemove(row); }} sx={{ color: SEVERITIES.broken.ink }}>Remove…</MenuItem>
          </Menu>
        </Stack>
      )}

      {failing && (
        <Box
          role="note"
          sx={{ gridArea: 'why', p: 1.5, borderRadius: 1, border: 1, borderColor: SEVERITIES.broken.line, bgcolor: SEVERITIES.broken.wash, maxWidth: 900 }}
        >
          <Typography variant="body2">{row.week.latest_failure.because}</Typography>
          {retryLine(rules, row.kind) && (
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{retryLine(rules, row.kind)}</Typography>
          )}
        </Box>
      )}
    </Box>
  );
}

PlaceRow.propTypes = {
  canChange: PropTypes.bool,
  note: PropTypes.object,
  onEnabled: PropTypes.func.isRequired,
  onRemove: PropTypes.func.isRequired,
  onSee: PropTypes.func.isRequired,
  onTest: PropTypes.func.isRequired,
  onThreshold: PropTypes.func.isRequired,
  row: PropTypes.object.isRequired,
  rules: PropTypes.object,
  test: PropTypes.object,
};
