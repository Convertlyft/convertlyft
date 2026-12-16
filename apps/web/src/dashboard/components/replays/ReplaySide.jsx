import * as React from 'react';
import PropTypes from 'prop-types';
import AccessTimeRoundedIcon from '@mui/icons-material/AccessTimeRounded';
import ArticleOutlinedIcon from '@mui/icons-material/ArticleOutlined';
import LaptopRoundedIcon from '@mui/icons-material/LaptopRounded';
import LoginRoundedIcon from '@mui/icons-material/LoginRounded';
import PhoneIphoneRoundedIcon from '@mui/icons-material/PhoneIphoneRounded';
import PublicRoundedIcon from '@mui/icons-material/PublicRounded';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Typography from '@mui/material/Typography';
import { tinted } from '../../internals/severity';
import { errorCard } from '../../internals/replay-room';
import { RETENTION_DAYS, channelWords, clock, deviceWords, keptUntil, shortWhen } from '../../internals/replay-view';
import { countryName } from '../../internals/homeFormat';
import { zoneWords } from '../../internals/reportZone';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

/**
 * The column beside the stage (Replays redesign, brief changes 4, 5 and 8): who
 * this visit was, the page error the browser reported, and what happened, in
 * plain words. Every fact comes from /session and the recording itself, so it
 * works for a recording from any date. The error card is red only when the
 * Errors room placed one of its errors in the site's own code (fix batch m3–4,
 * #9, kept); any other error is neutral and says why.
 */
const full = (n) => Number(n).toLocaleString('en-US');

function Fact({ icon: Icon, children }) {
  return (
    <Box component="li" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.25, py: 0.375 }}>
      <Icon sx={{ fontSize: 16, mt: '3px', color: 'text.secondary', flexShrink: 0 }} aria-hidden />
      <Typography component="span" variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{children}</Typography>
    </Box>
  );
}
Fact.propTypes = { children: PropTypes.node, icon: PropTypes.elementType.isRequired };

export function ThisVisit({ sessionId, session, meta, viewport, duration, pages, onNavigate }) {
  const when = shortWhen(session?.started_at ?? meta?.started_at);
  const device = session ? deviceWords(session) : null;
  const kept = keptUntil(meta);
  const screen = viewport ? `screen ${full(viewport.w)} × ${full(viewport.h)}` : null;
  return (
    <Card variant="outlined" component="section" aria-label="This visit">
      <CardContent>
        <Typography component="h3" variant="subtitle2">This visit</Typography>
        <Box component="ul" sx={{ listStyle: 'none', m: 0, mt: 1, p: 0 }}>
          {when && <Fact icon={AccessTimeRoundedIcon}>{when} {zoneWords()} · {clock(duration)} recorded</Fact>}
          {(device || screen) && (
            <Fact icon={device?.touch ? PhoneIphoneRoundedIcon : LaptopRoundedIcon}>
              {[device?.words, screen].filter(Boolean).join(' · ')}
            </Fact>
          )}
          {session?.country && <Fact icon={PublicRoundedIcon}>{countryName(session.country)}</Fact>}
          {session && <Fact icon={LoginRoundedIcon}>{channelWords(session)}</Fact>}
          <Fact icon={ArticleOutlinedIcon}>{pages === 1 ? '1 page' : `${full(pages)} pages`}</Fact>
        </Box>
        {kept && (
          <Typography variant="caption" sx={{ display: 'block', mt: 1.25, color: 'text.secondary' }}>
            Kept until {kept}. We keep recordings for {RETENTION_DAYS} days.
          </Typography>
        )}
        {onNavigate && (
          <Button size="small" onClick={() => onNavigate('sessions', { session: sessionId })} sx={{ mt: 0.75, ml: -1, textAlign: 'left', color: 'primary.main' }}>
            Read every step of this visit in {ROOMS.sessions.menu} →
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
ThisVisit.propTypes = {
  duration: PropTypes.number,
  meta: PropTypes.object,
  onNavigate: PropTypes.func,
  pages: PropTypes.number,
  session: PropTypes.object,
  sessionId: PropTypes.string,
  viewport: PropTypes.object,
};

/** The page errors this recording holds: red only for one the Errors room counts as the site's own. */
export function PageErrors({ rows, onNavigate }) {
  const errs = rows.filter((r) => r.event_key === 'exception');
  if (!errs.length) return null;
  const card = errorCard(errs.map((r) => ({ tone: r.chip?.tone ?? 'info', issue: r.issue })));
  return (
    <Card variant="outlined" sx={card.tone ? tinted('broken') : undefined}>
      <CardContent>
        <Typography component="h3" variant="subtitle2" gutterBottom>
          {errs.length === 1 ? `Page error at ${clock(errs[0].t_ms)}` : `${errs.length} page errors in this recording`}
        </Typography>
        {errs.slice(0, 3).map((r, i) => (
          <Box key={i} sx={{ mb: 0.75 }}>
            {errs.length > 1 && <Typography variant="caption" sx={{ color: 'text.secondary' }}>at {clock(r.t_ms)}</Typography>}
            <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>{r.detail || 'The browser sent no message with this error.'}</Typography>
          </Box>
        ))}
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
          This is what the browser reported. The line it came from, how often it happens and when it started are on
          its Errors page; this recording only knows that it happened here.{card.note ? ` ${card.note}` : ''}
        </Typography>
        {onNavigate && (
          <Button size="small" variant="outlined" sx={{ mt: 1 }} onClick={() => (card.issue ? onNavigate('errors', { issue: card.issue }) : onNavigate('errors'))}>
            {card.issue ? 'Open this error' : 'Open Errors'}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
PageErrors.propTypes = { onNavigate: PropTypes.func, rows: PropTypes.array.isRequired };

export function WhatHappened({ rows, selected, onJump, stepsFailed, onRetrySteps }) {
  const list = React.useRef(null);
  // The moment the link points to is in view inside the list, never by scrolling the page.
  React.useEffect(() => {
    const el = list.current?.querySelector('[aria-current="true"]');
    if (el && list.current) list.current.scrollTop = Math.max(0, el.offsetTop - list.current.offsetTop - 48);
  }, [selected]);
  return (
    <Card variant="outlined" component="section" aria-label="What happened">
      <CardContent>
        <Typography component="h3" variant="subtitle2">What happened ({full(rows.length)})</Typography>
        {stepsFailed && (
          <Box sx={{ mt: 1 }}>
            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
              We could not load this visit’s steps, so problems are not marked. The recording still plays.
            </Typography>
            <Button size="small" onClick={onRetrySteps} sx={{ ml: -1 }}>Try again</Button>
          </Box>
        )}
        <Box ref={list} sx={{ maxHeight: 320, overflow: 'auto', mt: 0.75, mx: -1, position: 'relative' }}>
          {rows.map((r, i) => (
            <ButtonBase
              key={`${r.kind}-${r.t_ms}-${i}`}
              onClick={() => onJump(i)}
              aria-current={i === selected ? 'true' : undefined}
              title={r.title}
              sx={{
                display: 'grid',
                gridTemplateColumns: '44px minmax(0, 1fr)',
                gap: 0.5,
                alignItems: 'start',
                justifyItems: 'start',
                width: '100%',
                minHeight: 36,
                px: 1,
                py: 0.875,
                borderRadius: '6px',
                textAlign: 'left',
                bgcolor: i === selected ? 'action.selected' : 'transparent',
                '&:hover': { bgcolor: i === selected ? 'action.selected' : 'action.hover' },
                '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'primary.light', outlineOffset: '-2px' },
              }}
            >
              <Typography component="span" sx={{ fontFamily: 'fontFamilyMono', fontSize: 12, lineHeight: '21px', color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>
                {clock(r.t_ms)}
              </Typography>
              <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {r.chip && (
                  <Chip component="span" size="small" label={r.chip.label} sx={{ mr: 0.75, verticalAlign: '1px', ...(r.chip.tone ? tinted(r.chip.tone) : {}) }} />
                )}
                <Typography component="span" variant="body2">{r.words}</Typography>
                {(r.why ?? []).map((w) => (
                  <Typography key={w} component="span" variant="caption" sx={{ display: 'block', mt: 0.25, color: 'text.secondary' }}>
                    {w}
                  </Typography>
                ))}
              </Box>
            </ButtonBase>
          ))}
        </Box>
      </CardContent>
    </Card>
  );
}
WhatHappened.propTypes = {
  onJump: PropTypes.func.isRequired,
  onRetrySteps: PropTypes.func,
  rows: PropTypes.array.isRequired,
  selected: PropTypes.number,
  stepsFailed: PropTypes.bool,
};
