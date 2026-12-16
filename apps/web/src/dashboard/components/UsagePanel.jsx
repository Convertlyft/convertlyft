import * as React from 'react';
import PropTypes from 'prop-types';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../internals/severity';
import { connectCall } from '../internals/connect-call';
import { answersLine, limitLine, meterLine, meterWarns, pausedLine, researchLine } from '../internals/usage-logic';

// Agent Surface S11 — usage and the budget, on request (D17 amended, P13, D31).
// Reads `/connect/usage`, the same read as the cvl_usage tool, so this card and
// an agent asking cannot be told two different things. Shown to any member.
// CVL-448 (a): no credit rows — credits are a hidden cost meter.
export default function UsagePanel({ ws, showMeters = true }) {
  const [usage, setUsage] = React.useState(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    setUsage(null);
    setFailed(false);
    connectCall(`/connect/usage?ws=${ws}`).then((res) => {
      if (cancelled) return;
      if (res.status === 200) setUsage(res.body);
      else setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ws]);

  if (failed) return null;
  if (!usage) return null;
  const paused = pausedLine(usage.daily_limit?.paused ?? null);
  // 0267: the three meters (Plans & billing draws them itself, PlanMeters, and asks this panel to skip them) for the account, this month.
  const meters = showMeters && usage.meters
    ? ['visits', 'pages', 'replays'].map((kind) => ({ kind, line: meterLine(kind, usage.meters[kind]), warn: meterWarns(usage.meters[kind]) })).filter((m) => m.line)
    : [];

  return (
    <Card variant="outlined" sx={{ mb: 2 }}>
      <CardContent>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>Usage this month{usage.month ? ` (${usage.month})` : ''}</Typography>
        <Stack spacing={0.75}>
          {meters.map((m) => (
            <Typography key={m.kind} variant="body2" sx={m.warn ? { color: SEVERITIES.warn.ink } : undefined}>{m.line}</Typography>
          ))}
          {limitLine(usage.daily_limit) && <Typography variant="body2">{limitLine(usage.daily_limit)}</Typography>}
          {paused && <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink }}>{paused}</Typography>}
          {researchLine(usage.research) && <Typography variant="body2">{researchLine(usage.research)}</Typography>}
          {answersLine(usage.tool_answers) && <Typography variant="body2">{answersLine(usage.tool_answers)}</Typography>}
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{usage.tool_answers?.tokens_note}</Typography>
        </Stack>
      </CardContent>
    </Card>
  );
}

UsagePanel.propTypes = {
  showMeters: PropTypes.bool,
  ws: PropTypes.string.isRequired,
};
