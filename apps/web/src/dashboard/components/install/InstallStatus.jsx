import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CancelRoundedIcon from '@mui/icons-material/CancelRounded';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import RadioButtonUncheckedRoundedIcon from '@mui/icons-material/RadioButtonUncheckedRounded';
import WarningRoundedIcon from '@mui/icons-material/WarningRounded';
import { SEVERITIES, tinted } from '../../internals/severity';
import {
  CHECK_CAPTION,
  NO_ADDRESS_CAPTION,
  STATUS_CHIP,
  addressRow,
  arrivalsRow,
  checkButton,
  checkOutcome,
  homepageRow,
  pageVerdict,
  statusLine,
} from '../../internals/install-page';

// "IS IT SENDING?" — one verdict, from the events that reached us, answered on
// load. Three rows that tick themselves; the check is a footnote in the footer
// and never changes the chip (app audit 2026-09-30, 01-first-day/install).

const ICONS = {
  ok: { Icon: CheckCircleRoundedIcon, color: SEVERITIES.win.ink, label: 'Done' },
  warn: { Icon: WarningRoundedIcon, color: SEVERITIES.warn.ink, label: 'Needs a look' },
  bad: { Icon: CancelRoundedIcon, color: SEVERITIES.broken.ink, label: 'Broken' },
  todo: { Icon: RadioButtonUncheckedRoundedIcon, color: 'text.faint', label: 'Not yet' },
};

function RowIcon({ icon }) {
  if (icon === 'pending') return <Skeleton variant="circular" width={18} height={18} sx={{ mt: '1px' }} />;
  const { Icon, color, label } = ICONS[icon];
  return (
    <Box role="img" aria-label={label} sx={{ display: 'flex', height: 21, alignItems: 'center', color }}>
      <Icon sx={{ fontSize: 20 }} />
    </Box>
  );
}

RowIcon.propTypes = { icon: PropTypes.string };

// One grid for the three rows (subgrid from 600 px), so every value starts
// where the longest label ends. On a phone: icon and label, then the value,
// then the action, each on its own line.
const LIST = {
  listStyle: 'none',
  m: 0,
  p: 0,
  display: { xs: 'block', sm: 'grid' },
  gridTemplateColumns: '20px fit-content(25rem) minmax(0, 1fr) auto',
  columnGap: '12px',
};
const ROW = {
  gridColumn: '1 / -1',
  display: 'grid',
  gridTemplateColumns: { xs: '20px minmax(0, 1fr)', sm: 'subgrid' },
  columnGap: '12px',
  rowGap: { xs: '2px', sm: 0 },
  alignItems: 'start',
  py: 1.5,
  borderTop: '1px solid',
  borderColor: 'divider',
};

function Row({ icon, label, value, note, action, width = '50%' }) {
  return (
    <Box component="li" sx={ROW}>
      <RowIcon icon={icon} />
      <Typography variant="body2" sx={{ fontWeight: 600, pr: { sm: 3 } }}>{label}</Typography>
      <Box sx={{ gridColumn: { xs: 2, sm: 'auto' }, minWidth: 0, overflowWrap: 'anywhere' }}>
        {icon === 'pending' ? (
          <Skeleton variant="text" width={width} />
        ) : (
          <Typography variant="body2" component="div" sx={{ color: 'text.secondary' }}>{value}</Typography>
        )}
        {note && (
          <Typography variant="caption" sx={{ display: 'block', mt: 0.25, color: 'text.secondary' }}>{note}</Typography>
        )}
      </Box>
      {action ? (
        <Box sx={{ gridColumn: { xs: 2, sm: 'auto' }, whiteSpace: 'nowrap' }}>{action}</Box>
      ) : (
        <Box sx={{ display: { xs: 'none', sm: 'block' } }} />
      )}
    </Box>
  );
}

Row.propTypes = {
  action: PropTypes.node,
  icon: PropTypes.string,
  label: PropTypes.string,
  note: PropTypes.node,
  value: PropTypes.node,
  width: PropTypes.string,
};

const actionLink = (text, onClick) => (
  <Link component="button" type="button" variant="body2" onClick={onClick} sx={{ color: 'text.secondary' }}>
    {text}
  </Link>
);

/** Row 3's figures: one line from 600 px, one per line on a phone. Full number / date on hover. */
function Parts({ parts }) {
  return parts.map((p, i) => (
    <Box key={p.text} component="span" sx={{ display: { xs: 'block', sm: 'inline' } }}>
      <span title={p.title}>{p.text}</span>
      {i < parts.length - 1 ? ' · ' : ''}
    </Box>
  ));
}

function Outcome({ outcome, noAddress }) {
  if (!outcome) {
    return (
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0 }}>
        {noAddress ? NO_ADDRESS_CAPTION : CHECK_CAPTION}
      </Typography>
    );
  }
  if (outcome.kind === 'clean') {
    return (
      <Typography variant="body2" sx={{ display: 'flex', gap: 0.75, alignItems: 'flex-start', color: SEVERITIES.win.ink }}>
        <CheckRoundedIcon sx={{ fontSize: 18, mt: '1px' }} />
        <span>{outcome.text}</span>
      </Typography>
    );
  }
  const ink = outcome.severity ? SEVERITIES[outcome.severity].ink : 'text.secondary';
  return (
    <>
      <Typography variant="body2" sx={{ color: ink }}>{outcome.text}</Typography>
      {outcome.recommendation && <Typography variant="body2" sx={{ mt: 0.5 }}>{outcome.recommendation}</Typography>}
    </>
  );
}

Outcome.propTypes = { noAddress: PropTypes.bool, outcome: PropTypes.object };

export default function InstallStatus({
  tag, detect, detectDone, verify, verifyError, check, checkRefused, checkFailed, busy, now, onCheck, onNavigate,
}) {
  const verdict = pageVerdict({ verify, verifyError, detect });
  const chip = STATUS_CHIP[verdict];
  const line = statusLine(verdict, verify);
  const r1 = addressRow(tag, detect);
  const r2 = homepageRow({ detect, detectDone, check });
  const r3 = arrivalsRow(verdict, verify, now);
  const noAddress = r1.icon === 'todo';
  const button = checkButton({ loading: !tag && !detect, noAddress, busy, readOnce: Boolean(detect || check) });
  const outcome = checkOutcome(check, checkRefused, checkFailed);
  const toSettings = () => onNavigate?.('settings', { section: 'site' });

  return (
    <Card
      component="section"
      aria-label="Is it sending?"
      variant="outlined"
      sx={{ p: { xs: 2, sm: 2.5 }, ...(chip.severity === 'info' ? {} : { borderColor: SEVERITIES[chip.severity].line }) }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
        <Typography component="h3" variant="subtitle2">Is it sending?</Typography>
        <Chip size="small" label={chip.label} sx={tinted(chip.severity)} />
      </Stack>
      {line ? (
        <Typography variant="body1" sx={{ mb: 1 }}>{line}</Typography>
      ) : (
        <Skeleton variant="text" width="58%" sx={{ mb: 1 }} />
      )}

      <Box component="ul" sx={LIST}>
        <Row
          icon={r1.icon}
          label="Your site’s address"
          width="34%"
          value={r1.url ? <Link href={r1.url} target="_blank" rel="noreferrer">{r1.url}</Link> : r1.value}
          note={r1.note}
          action={r1.action ? actionLink(r1.action, toSettings) : null}
        />
        <Row
          icon={r2.icon}
          label="The line is on your homepage, with this site’s key"
          width="52%"
          value={r2.ink ? <Box component="span" sx={{ color: SEVERITIES[r2.ink].ink }}>{r2.value}</Box> : r2.value}
          note={r2.note}
        />
        <Row
          icon={r3.icon}
          label="Events are arriving"
          width="60%"
          value={r3.parts ? <Parts parts={r3.parts} /> : r3.text}
          note={r3.note}
        />
      </Box>

      <Box
        sx={{
          display: 'flex',
          flexDirection: { xs: 'column', sm: 'row' },
          alignItems: { xs: 'stretch', sm: 'center' },
          gap: { xs: 1.25, sm: 2 },
          pt: 2,
          borderTop: '1px solid',
          borderColor: 'divider',
        }}
      >
        <Button variant="outlined" size="small" disabled={button.disabled} onClick={onCheck} sx={{ flexShrink: 0 }}>
          {button.label}
        </Button>
        <Box sx={{ minWidth: 0 }}>
          <Outcome outcome={outcome} noAddress={noAddress} />
        </Box>
      </Box>
    </Card>
  );
}

InstallStatus.propTypes = {
  busy: PropTypes.bool,
  check: PropTypes.object,
  checkFailed: PropTypes.bool,
  checkRefused: PropTypes.bool,
  detect: PropTypes.object,
  detectDone: PropTypes.bool,
  now: PropTypes.number,
  onCheck: PropTypes.func,
  onNavigate: PropTypes.func,
  tag: PropTypes.object,
  verify: PropTypes.object,
  verifyError: PropTypes.bool,
};
