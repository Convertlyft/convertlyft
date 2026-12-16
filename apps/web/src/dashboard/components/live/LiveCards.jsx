import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { compactNumber, fullNumber } from '../../internals/liveFormat';
import { CARD_DEFINITIONS, cardSubs, convertedTip, peopleSub } from '../../internals/livePage';
import { TermTip } from '../MetricTerm';

// Four cards in a row at lg, 2x2 below: who is here now, then today's three
// figures from /live. Each title has a dotted underline that opens its
// definition and time window — on hover, on focus, or on a tap at 390 — and
// the converted card's 0 line opens what counts the same way (TermTip, shared
// with What to do).

/** The one place green appears on Live: someone was active in the last 5 minutes. */
export function LiveDot({ size = 8, pulse = false }) {
  return (
    <Box
      component="span"
      aria-hidden="true"
      sx={{
        display: 'inline-block',
        flexShrink: 0,
        width: size,
        height: size,
        borderRadius: '50%',
        bgcolor: SEVERITIES.win.ink,
        ...(pulse
          ? {
              '@keyframes cvlLivePulse': { '0%, 100%': { opacity: 1 }, '50%': { opacity: 0.3 } },
              animation: 'cvlLivePulse 2s ease-in-out infinite',
              '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
            }
          : {}),
      }}
    />
  );
}

LiveDot.propTypes = { pulse: PropTypes.bool, size: PropTypes.number };

/** A headline figure: compact, with the full number on hover when they differ. */
function Figure({ value }) {
  const short = compactNumber(value);
  const full = fullNumber(value);
  return (
    <Typography variant="h4" component="p" title={short !== full ? full : undefined} sx={{ m: 0 }}>
      {short}
    </Typography>
  );
}

Figure.propTypes = { value: PropTypes.number };

function StatCard({ title, definition, value, sub, dot }) {
  const [card, setCard] = React.useState(null);
  return (
    <Card ref={setCard} variant="outlined" sx={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 0.25, p: { xs: 2, sm: 2.5 } }}>
      {/* Two title lines reserved on a phone, so the figures line up across the 2x2. */}
      <Box sx={{ minHeight: { xs: 42, sm: 0 }, display: 'flex', alignItems: 'flex-start' }}>
        {/* Opens below the card, so the figure stays readable. */}
        <TermTip
          label={title}
          definition={definition}
          anchor={card}
          sx={(t) => ({ alignSelf: 'flex-start', textAlign: 'left', ...t.typography.subtitle2, color: 'text.primary' })}
        />
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.75 }}>
        {dot && <LiveDot pulse />}
        <Figure value={value} />
      </Box>
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
        {sub}
      </Typography>
    </Card>
  );
}

StatCard.propTypes = {
  definition: PropTypes.string.isRequired,
  dot: PropTypes.bool,
  sub: PropTypes.node,
  title: PropTypes.string.isRequired,
  value: PropTypes.number,
};

export const CARDS_GRID_SX = {
  display: 'grid',
  gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' },
  gap: 2,
};

/**
 * @param {{ here: number, newestMs: number | null, now: number, live: Record<string, number> | null, green: boolean }} props
 *   `green`: the page may say someone is here (fresh read, not paused).
 */
export default function LiveCards({ here, newestMs, now, live, green }) {
  const subs = cardSubs(live);
  const tip = convertedTip(live);
  return (
    <Box sx={CARDS_GRID_SX}>
      <StatCard
        title="People on the site now"
        definition={CARD_DEFINITIONS.people}
        value={here}
        sub={peopleSub({ here, newestMs, now })}
        dot={green && here > 0}
      />
      <StatCard title="Visitors today" definition={CARD_DEFINITIONS.visitors} value={live?.visitors} sub={subs.visitors} />
      <StatCard title="Visits from paid ads today" definition={CARD_DEFINITIONS.paid} value={live?.paid} sub={subs.paid} />
      <StatCard
        title="Visits that converted today"
        definition={CARD_DEFINITIONS.converted}
        value={live?.conversions}
        sub={tip ? <TermTip label={subs.converted} definition={tip} data-term="conversion" /> : subs.converted}
      />
    </Box>
  );
}

LiveCards.propTypes = {
  green: PropTypes.bool,
  here: PropTypes.number.isRequired,
  live: PropTypes.object,
  newestMs: PropTypes.number,
  now: PropTypes.number.isRequired,
};
