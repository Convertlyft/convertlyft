import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { siteShortClock, siteStamp, sameSiteDay, visitAge } from '../../internals/liveFormat';
import { asideNote, asideWhy, errorLine, visitSources, visitSteps } from '../../internals/liveSteps';
import { wallMs, zoneWords } from '../../internals/reportZone';

// One visit, opened in place: where it came from and what it did, read from
// /session (the Sessions drawer's own read). The list around it stays where it
// was; "Open the full visit" is the Sessions drawer, as a row click used to be.

const DAY_MS = 86_400_000;
const DOT = { broken: SEVERITIES.broken.ink, warn: SEVERITIES.warn.ink, win: SEVERITIES.win.ink };

const KeyLabel = ({ children }) => (
  <Typography
    component="h4"
    sx={(t) => ({ m: 0, mb: 1, fontFamily: t.typography.fontFamilyMono, fontSize: 11.5, fontWeight: 500, letterSpacing: '0.02em', color: 'text.secondary' })}
  >
    {children}
  </Typography>
);

KeyLabel.propTypes = { children: PropTypes.node };

/** "Started 17:45" / "Started yesterday, 21:05" from /session's `started_at`, the site's wall clock. */
function startedText(startedAt, now) {
  const ms = wallMs(startedAt);
  if (Number.isNaN(ms)) return null;
  if (sameSiteDay(ms, now)) return siteShortClock(ms);
  if (sameSiteDay(ms, now - DAY_MS)) return `yesterday, ${siteShortClock(ms)}`;
  return visitAge(ms, now);
}

export default function LiveVisitPanel({ ws, visit, now, onNavigate }) {
  const [data, setData] = React.useState(null);
  const [failed, setFailed] = React.useState(false);

  // Read again when the visit itself moves on, so its steps keep up.
  React.useEffect(() => {
    let cancelled = false;
    setFailed(false);
    (async () => {
      try {
        const res = await fetch(`/session?ws=${ws}&id=${encodeURIComponent(visit.id)}`);
        if (!res.ok) throw new Error(String(res.status));
        const body = await res.json();
        if (body?.error) throw new Error(String(body.error));
        if (!cancelled) setData(body);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ws, visit.id, visit.lastMs]);

  const s = data?.session;
  const aside = visit.asideErr;
  const siteErr = visit.siteErrors[0] ?? null;
  const { steps, earlier } = data
    ? visitSteps(data, { asideKey: aside?.key, asideLabel: aside ? asideNote(aside.why) : '' })
    : { steps: [], earlier: 0 };
  const started = s?.started_at ? startedText(s.started_at, now) : null;
  const sources = s ? visitSources(s) : [];
  const openFull = () => onNavigate('sessions', { session: visit.id });

  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) minmax(0, 1.7fr)' },
        gap: { xs: 1.5, sm: '12px 40px' },
        px: 2,
        pt: 0.25,
        pb: 2.5,
        // Inside a table cell the theme sets tabular figures, which spread "Oct 4, 16:05".
        fontVariantNumeric: 'normal',
      }}
    >
      <Typography variant="caption" sx={{ gridColumn: '1 / -1', color: 'text.secondary' }}>
        {visit.here ? 'Last active' : 'Last seen'}{' '}
        <Box component="b" sx={{ fontWeight: 600, color: 'text.primary' }}>
          {siteStamp(visit.lastMs)}
        </Box>{' '}
        {zoneWords()}
      </Typography>

      <Box>
        <KeyLabel>Where they came from</KeyLabel>
        {!data && !failed && <Skeleton width="60%" />}
        {failed && (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            We can&rsquo;t read this visit&rsquo;s details right now. The full visit may still open.
          </Typography>
        )}
        {s && (
          <>
            {sources.length > 0 ? (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                {sources.map((label) => (
                  <Chip key={label} label={label} />
                ))}
              </Box>
            ) : (
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                Not recorded for this visit.
              </Typography>
            )}
            {started && (
              <Typography variant="caption" component="p" sx={{ mt: 1, color: 'text.secondary' }}>
                Started {started}
              </Typography>
            )}
          </>
        )}
        {data && siteErr && (
          <Box sx={{ mt: 2, pt: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
            <Typography variant="body2" sx={{ color: SEVERITIES.broken.ink }}>
              {errorLine(data, siteErr)}
            </Typography>
            <Button size="small" variant="text" onClick={() => onNavigate('errors')} sx={{ mt: 0.5, ml: -1.25 }}>
              See it in Errors
            </Button>
          </Box>
        )}
        {data && !siteErr && aside && (
          <Box sx={{ mt: 2, pt: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
            <Typography variant="body2">
              <b>Not your site.</b>{' '}
              <Box component="span" sx={{ color: 'text.secondary' }}>
                {asideWhy(aside.why, s?.utmSource)}
              </Box>
            </Typography>
          </Box>
        )}
      </Box>

      <Box>
        <KeyLabel>What they did</KeyLabel>
        {!data && !failed && [0, 1, 2].map((k) => <Skeleton key={k} width={`${70 - k * 12}%`} />)}
        {earlier > 0 && (
          <Typography variant="caption" component="p" sx={{ mb: 0.75, color: 'text.secondary' }}>
            {earlier} earlier {earlier === 1 ? 'step is' : 'steps are'} in the full visit.
          </Typography>
        )}
        {steps.length > 0 && (
          <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0, maxWidth: 560 }}>
            {steps.map((st, k) => (
              <Box
                component="li"
                // Steps have no id of their own; their order is fixed for one read.
                // eslint-disable-next-line react/no-array-index-key
                key={k}
                sx={{ display: 'grid', gridTemplateColumns: '8px minmax(0, 1fr) auto', alignItems: 'baseline', columnGap: 1.25, py: 0.375, fontSize: 13.5, lineHeight: 1.45 }}
              >
                <Box
                  component="i"
                  aria-hidden="true"
                  sx={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    transform: 'translateY(-1px)',
                    ...(st.sev === 'aside'
                      ? { boxShadow: (t) => `inset 0 0 0 1.5px ${(t.vars || t).palette.text.secondary}` }
                      : { bgcolor: DOT[st.sev] ?? 'text.secondary' }),
                  }}
                />
                <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere', color: st.sev === 'aside' ? 'text.secondary' : 'text.primary' }}>
                  {st.label}
                  {st.from && (
                    <Box component="small" sx={{ display: 'block', fontSize: 12, color: 'text.secondary' }}>
                      {st.from}
                    </Box>
                  )}
                </Box>
                <Box component="span" sx={(t) => ({ fontFamily: t.typography.fontFamilyMono, fontSize: 12, color: 'text.secondary', whiteSpace: 'nowrap' })}>
                  {st.time}
                </Box>
              </Box>
            ))}
          </Box>
        )}
        <Button size="small" variant="outlined" onClick={openFull} sx={{ mt: 1.5, width: { xs: '100%', sm: 'auto' } }}>
          Open the full visit
        </Button>
      </Box>
    </Box>
  );
}

LiveVisitPanel.propTypes = {
  now: PropTypes.number.isRequired,
  onNavigate: PropTypes.func.isRequired,
  visit: PropTypes.shape({
    asideErr: PropTypes.object,
    here: PropTypes.bool,
    id: PropTypes.string.isRequired,
    lastMs: PropTypes.number.isRequired,
    siteErrors: PropTypes.arrayOf(PropTypes.string).isRequired,
  }).isRequired,
  ws: PropTypes.string,
};
