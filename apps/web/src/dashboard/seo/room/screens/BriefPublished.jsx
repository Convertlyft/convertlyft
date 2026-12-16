import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControl from '@mui/material/FormControl';
import FormLabel from '@mui/material/FormLabel';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Pill } from '../kit';
import { fmtDate, fmtNum, pathOf } from '../format';
import { roomAction, sayRefusal } from '../api';
import { ActionButton, DONE_MS, TAP_SX } from '../action';
import { Section, itemLabel } from './BriefDrawer';
import { SEO_ACTION as A, SEO_PUBLISHED as P } from '../../../../../../../packages/db/src/owner-words';

const fill = (s, vars) => Object.entries(vars).reduce((t, [k, v]) => t.replace(`{${k}}`, String(v)), s);
const WRAP = { overflowWrap: 'anywhere', minWidth: 0 };
const WAIT = { views: P.waitViews, position_views: P.waitPositionViews, clicks: P.waitClicks };
const SIGNAL = { views: P.views, position: P.position, clicks: P.clicks };

/** Worked's headline in words (owner Q5): never a cause; what it waits for, or about the same when nothing moved. */
export function workedHeadline(w) {
  if (!w) return null;
  if (w.state === 'measuring') return `${P.worked}: ${fill(P.measuring, { n: w.daysLeft, days: w.daysLeft === 1 ? 'day' : 'days' })}`;
  if (w.state === 'no_search_console') return P.noSearchConsole;
  if (w.state === 'no_before') return P.noBefore;
  if (w.state === 'worked') return P.worked;
  if (w.state === 'worse') return P.gotWorse;
  return `${P.noClearChange} — ${w.waitingFor ? fill(P.waitingFor, { what: WAIT[w.waitingFor] ?? w.waitingFor }) : P.aboutSame}`;
}

/** One signal's before → after; why it does not count, or that it moved less than the minimum (CVL-482). */
export function signalLine(s) {
  const v = (x) => (x == null ? '—' : s.key === 'position' ? String(x) : fmtNum(x));
  const why = !s.usable ? ` · ${P.tooFew}` : s.dir === 'flat' ? ` · ${P.aboutSame}` : '';
  return `${SIGNAL[s.key]} ${v(s.before)} → ${v(s.after)}${why}`;
}

/** Why a tracked search is offered to swap out (owner Q12). */
export function whyWeak(w) {
  if (w.kind === 'not_seen_for') return fill(P.whyNotSeenFor, { depth: w.depth, n: w.weeks, weeks: w.weeks === 1 ? 'week' : 'weeks' });
  if (w.kind === 'never_seen') return fill(P.whyNeverSeen, { depth: w.depth });
  if (w.kind === 'seen_on') return fill(P.whySeenOn, { date: fmtDate(w.date) });
  return P.whyNotChecked;
}

/** Owner Q6/Q12: one tap to track the brief's search, never automatic; at the limit, one of the weakest swapped out. */
function TrackOffer({ ws, market, track, toast, onDone }) {
  const [shown, setShown] = React.useState(true);
  if (!track || !shown) return null;
  const send = async (body, said) => {
    const r = await roomAction('track-keywords', ws, { keywords: [track.search], market, ...body });
    if (!r.ok) return sayRefusal(`track “${track.search}”`, r);
    toast?.(said);
    setTimeout(() => { setShown(false); onDone?.(); }, DONE_MS);
    return true;
  };
  const used = track.limit == null ? fill(P.trackCount, { used: fmtNum(track.used) }) : fill(P.trackUsed, { used: fmtNum(track.used), limit: fmtNum(track.limit) });
  return (
    <Box data-track-offer={track.atLimit ? 'swap' : 'track'} sx={{ mt: 1.5, pt: 1.5, borderTop: 1, borderColor: 'divider', ...WRAP }}>
      {track.atLimit ? (
        <>
          <Typography variant="body2" sx={WRAP}>{fill(P.swapAsk, { limit: fmtNum(track.limit), search: track.search })}</Typography>
          <Stack component="ul" spacing={1} sx={{ m: 0, mt: 1, p: 0, listStyle: 'none' }}>
            {track.weakest.map((w) => (
              <Stack component="li" key={w.keyword} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="body2" sx={{ flexGrow: 1, ...WRAP }}>
                  {w.keyword} <Box component="span" sx={{ color: 'text.secondary' }}>· {whyWeak(w.why)}</Box>
                </Typography>
                <ActionButton kind="short" label={P.swap} aria-label={`${P.swap}: ${w.keyword}`} doneLabel={A.saved} run={() => send({ swapOut: [w.keyword] }, P.searchesSwapped)} />
              </Stack>
            ))}
          </Stack>
        </>
      ) : (
        <Typography variant="body2" sx={WRAP}>{fill(P.trackAsk, { search: track.search })} <Box component="span" sx={{ color: 'text.secondary' }}>{used}</Box></Typography>
      )}
      <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
        {track.atLimit ? null : <ActionButton kind="short" variant="contained" label={P.track} doneLabel={A.searchTracked} run={() => send({}, A.searchTracked)} />}
        <Button color="inherit" size="small" sx={TAP_SX} onClick={() => setShown(false)}>{P.notNow}</Button>
      </Stack>
    </Box>
  );
}
TrackOffer.propTypes = { ws: PropTypes.string.isRequired, market: PropTypes.string, track: PropTypes.object, toast: PropTypes.func, onDone: PropTypes.func };

/**
 * CVL-482 2.1 (rework of #1268 on #1461): after the brief — I've published (#1461's publish on the brief's draft, the
 * address on the site's own domain), Confirmed live once a crawl reads the page with the draft's title and H1, each
 * checklist item ticked by that crawl, Worked over the 28 days after, and the Track offer (seo-brief-live.mjs).
 */
export default function BriefPublished({ ws, b, market = null, toast = null, onChanged = null }) {
  const after = b.after ?? { published: null, checks: [], worked: null, track: null };
  const [url, setUrl] = React.useState(null);
  const [refusal, setRefusal] = React.useState(null);
  const p = after.published;
  const w = after.worked;
  const open = (u) => { setRefusal(null); setUrl(u); };
  const save = async () => {
    const r = await roomAction('brief-published', ws, { keyword: b.keyword, market, url });
    // Refused (an address off the site, say): the dialog keeps what the owner typed and says why, under the field.
    if (!r.ok) { if (r.reason) setRefusal(r.reason); else sayRefusal('mark it published', r); return false; }
    toast?.(P.markedPublished);
    setTimeout(() => { setUrl(null); onChanged?.(); }, DONE_MS);
    return true;
  };
  return (
    <Section title={P.afterPublish}>
      <Box data-brief="after" sx={WRAP}>
        {!p ? (
          <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>{P.notYet}</Typography>
            <Button variant="contained" size="small" sx={TAP_SX} onClick={() => open(b.page ?? '')}>{P.iPublished}</Button>
          </Stack>
        ) : (
          <Stack spacing={1}>
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Pill tone={p.confirmedAt ? 'success' : 'info'}>{p.confirmedAt ? P.confirmedLive : P.published}</Pill>
              <Typography variant="body2" sx={WRAP}>{fill(p.confirmedAt ? P.confirmedOn : P.publishedAt, { path: pathOf(p.url), date: fmtDate(p.confirmedAt ?? p.at) })}</Typography>
            </Stack>
            {p.confirmedAt ? null : <Typography variant="body2" sx={{ color: 'text.secondary' }}>{P.waitingCrawl}</Typography>}
            {after.checks.length ? (
              <Stack component="ul" spacing={0.5} sx={{ m: 0, p: 0, listStyle: 'none' }} aria-label={P.crawlSaw}>
                {after.checks.map((c) => {
                  const item = (b.checklist ?? []).find((x) => `${x.kind}:${x.item}` === c.check);
                  return (
                    <Typography component="li" key={c.check} variant="body2" data-check={c.passed ? 'seen' : 'not-seen'} sx={WRAP}>
                      <Box component="span" aria-hidden="true" sx={{ mr: 0.75, color: c.passed ? 'success.main' : 'text.disabled' }}>{c.passed ? '✓' : '○'}</Box>
                      {item ? itemLabel(item) : c.check.replace(/^[a-z]+:/, '')}
                      {c.passed ? null : <Box component="span" sx={{ color: 'text.secondary' }}> — {P.notSeenYet}</Box>}
                    </Typography>
                  );
                })}
              </Stack>
            ) : null}
            {w ? (
              <Box data-worked={w.state}>
                <Typography variant="body2" sx={{ fontWeight: 600, ...WRAP }}>{workedHeadline(w)}</Typography>
                {w.signals ? (
                  <Stack component="ul" spacing={0.25} sx={{ m: 0, pl: 2.5 }}>
                    {w.signals.map((s) => <Typography component="li" key={s.key} variant="body2" data-signal={s.key} sx={WRAP}>{signalLine(s)}</Typography>)}
                  </Stack>
                ) : null}
                {w.signals ? <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>{P.workedNote}</Typography> : null}
              </Box>
            ) : null}
            <TrackOffer ws={ws} market={market} track={after.track} toast={toast} onDone={onChanged} />
            <Box><Button size="small" sx={TAP_SX} onClick={() => open(p.url ?? '')}>{P.elsewhere}</Button></Box>
          </Stack>
        )}
      </Box>
      <Dialog open={url !== null} onClose={() => setUrl(null)} aria-labelledby="brief-published-title" fullWidth maxWidth="sm">
        <DialogTitle id="brief-published-title">{P.iPublished}</DialogTitle>
        <DialogContent>
          <FormControl fullWidth sx={{ mt: 1 }}>
            <FormLabel htmlFor="brief-published-url">{P.where}</FormLabel>
            <TextField id="brief-published-url" fullWidth autoFocus type="url" placeholder="https://" value={url ?? ''}
              onChange={(e) => { setUrl(e.target.value); setRefusal(null); }} error={Boolean(refusal)} helperText={refusal ?? P.whereHelp} FormHelperTextProps={{ sx: WRAP }} />
          </FormControl>
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setUrl(null)}>{P.cancel}</Button>
          <ActionButton kind="short" variant="contained" size="medium" label={P.iPublished} busyLabel={A.marking} doneLabel={A.marked} disabled={!String(url ?? '').trim()} run={save} />
        </DialogActions>
      </Dialog>
    </Section>
  );
}
BriefPublished.propTypes = { ws: PropTypes.string.isRequired, b: PropTypes.object.isRequired, market: PropTypes.string, toast: PropTypes.func, onChanged: PropTypes.func };
