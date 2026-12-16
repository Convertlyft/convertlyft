import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import { INSTALL_SENDING, INSTALL_SILENT } from '../../../../../../packages/db/src/install-copy';
import { SEVERITIES, tinted } from '../../internals/severity';
import {
  OWN_VISIT,
  UNREAD,
  WRONG_KEY_LINE,
  checkLine,
  hostOf,
  peopleToday,
  proofLine,
  visitState,
  waitingLine,
  whenText,
} from '../../internals/setup-visit';
import { Spinner } from './SetupStatusBar';
import { TagLiveCard } from '../HomeGuide';
import { zoneDay, zoneWords } from '../../internals/reportZone';

// Step 3 — First visit (app audit 2026-09-30, 01-first-day/setup). The proof
// is the page views that reached us: one block that agrees with itself, the
// five newest as the evidence, and the homepage check as one diagnostic line
// inside that block — never a second verdict. Not yet is grey, never red.

const FOOT = () =>
  `The five most recent page views when this page opened. Bot visits we filtered out are not listed, and neither are visits from you while you are signed in here. Times are when the visitor’s browser recorded the view, in ${zoneWords()}. The `;

function CheckRow({ line, rule }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { sm: 'flex-start' }, gap: { xs: 0.75, sm: 1.25 }, mt: 1.5, pt: 1.5, borderTop: '1px solid', borderColor: rule }}>
      {line.chip && <Chip size="small" label={line.chip} sx={{ ...tinted(line.severity), alignSelf: 'flex-start' }} />}
      <Typography variant="body2" sx={{ color: line.chip ? 'text.primary' : SEVERITIES[line.severity].ink }}>{line.text}</Typography>
    </Box>
  );
}

CheckRow.propTypes = { line: PropTypes.object, rule: PropTypes.string };

function People({ live }) {
  const p = peopleToday(live);
  if (!p) return null;
  return (
    <>
      , and{' '}
      {p.figure ? (
        <>
          <span title={p.full}>{p.figure}</span> {p.rest}
        </>
      ) : (
        p.text
      )}
    </>
  );
}

People.propTypes = { live: PropTypes.object };

function Proof({ pageViews, live, line }) {
  const sending = pageViews.fresh;
  const sev = SEVERITIES[sending ? 'win' : 'warn'];
  const { lead, tail } = proofLine(pageViews);
  return (
    <Box role="status" sx={{ p: 2, border: '1px solid', borderColor: sev.line, borderRadius: 1, bgcolor: sev.wash }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 10px' }}>
        <Chip size="small" label={sending ? 'Sending' : 'Silent'} sx={tinted(sending ? 'win' : 'warn')} />
        <Typography variant="body1" sx={{ fontWeight: 600 }}>{sending ? INSTALL_SENDING : INSTALL_SILENT}</Typography>
      </Box>
      <Typography variant="body2" sx={{ mt: 0.75 }}>
        {lead}
        <People live={live} />.{tail}
      </Typography>
      {line && <CheckRow line={line} rule={sev.line} />}
    </Box>
  );
}

Proof.propTypes = { line: PropTypes.object, live: PropTypes.object, pageViews: PropTypes.object };

function Waiting({ pageViews, line, hasAddress, onBack, siteUrl, wrongKey = false }) {
  // A check that found a fault is the next thing to act on; "open the site"
  // beside it would give two next steps that disagree. CVL-500 A: so is a tag
  // with another site's key — a visit through it never reaches this site.
  const fault = (line?.chip && line.severity !== 'win') || wrongKey;
  return (
    <Box role="status" sx={{ p: 2, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
        <Spinner />
        <Typography variant="body1" sx={{ fontWeight: 600 }}>Waiting for the first page view.</Typography>
      </Box>
      <Typography variant="body2" sx={{ mt: 0.75 }}>{waitingLine(pageViews)}</Typography>
      {hasAddress && !fault && <Typography variant="body2" sx={{ mt: 0.75, color: 'text.secondary' }}>{OWN_VISIT}</Typography>}
      {wrongKey && <Typography variant="body2" sx={{ mt: 0.75, color: SEVERITIES.broken.ink }}>{WRONG_KEY_LINE}</Typography>}
      {line && <CheckRow line={line} rule="divider" />}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.75 }}>
        {hasAddress && !fault && hostOf(siteUrl) ? (
          <Button variant="contained" size="small" component="a" href={siteUrl} target="_blank" rel="noopener" sx={{ width: { xs: '100%', sm: 'auto' } }}>
            Open {hostOf(siteUrl)} ↗
          </Button>
        ) : null}
        <Button variant={hasAddress && !fault && hostOf(siteUrl) ? 'outlined' : 'contained'} size="small" onClick={onBack} sx={{ width: { xs: '100%', sm: 'auto' } }}>
          Back to Add the tag
        </Button>
      </Box>
    </Box>
  );
}

Waiting.propTypes = { hasAddress: PropTypes.bool, line: PropTypes.object, onBack: PropTypes.func, pageViews: PropTypes.object, siteUrl: PropTypes.string, wrongKey: PropTypes.bool };

function Views({ pageViews, onNavigate, ws }) {
  return (
    <>
      <Typography component="h4" variant="subtitle2" sx={{ mt: 2.5, mb: 1, fontWeight: 600 }}>Latest page views</Typography>
      <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, overflow: 'hidden', bgcolor: 'background.paper' }}>
        <Table size="small" aria-label="Latest page views" sx={{ tableLayout: 'fixed' }}>
          <TableHead>
            <TableRow>
              <TableCell>Page</TableCell>
              <TableCell sx={{ width: { xs: 128, sm: 148 } }}>When</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {pageViews.views.slice(0, 5).map((v, i) => (
              <TableRow key={`${i}-${v.d}-${v.t}`}>
                <TableCell sx={{ height: 44 }}>
                  <Box
                    title={v.path}
                    sx={(t) => ({ fontFamily: t.typography.fontFamilyMono, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })}
                  >
                    {v.path}
                  </Box>
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap', fontSize: 13, color: 'text.secondary' }}>{whenText(v, pageViews.today, 'cell')}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Typography variant="caption" component="p" sx={{ m: 0, px: 2, py: 1.25, lineHeight: 1.5, color: 'text.secondary', bgcolor: 'background.inset', borderTop: '1px solid', borderColor: 'divider' }}>
          {FOOT()}
          <Link
            href={`#/live?ws=${encodeURIComponent(ws ?? '')}`}
            onClick={(e) => {
              e.preventDefault();
              onNavigate?.('live');
            }}
            sx={{ color: 'text.primary', fontWeight: 500 }}
          >
            Live page
          </Link>{' '}
          follows them as they arrive.
        </Typography>
      </Box>
    </>
  );
}

Views.propTypes = { onNavigate: PropTypes.func, pageViews: PropTypes.object, ws: PropTypes.string };

export default function SetupVisit({
  pageViews, live, check, checkRefused, checkFailed, busy, hasAddress, onCheck, onBack, onHome, onNavigate, ws,
  first = null, siteUrl = null, wrongKey = false, homeQuiet = false,
}) {
  const state = visitState(pageViews);
  // The live switch (/install-live, any visitor) beats the 10-second page-view read to the first event.
  const liveNow = first?.state === 'live';
  const has = state === 'sending' || state === 'silent' || liveNow;
  // Only bot reports so far is still a wait for the first person (waitingLine says which).
  const waiting = state === 'waiting' || state === 'bot_filtered_only';
  const today = pageViews?.today ?? zoneDay(Date.now());
  const line = checkLine({ check, refused: checkRefused, failed: checkFailed, today });
  const label = busy ? 'Checking your homepage…' : has || check ? 'Check my homepage again' : 'Check my homepage';
  const checkButton = (
    <Button size="small" variant="text" disabled={busy || !hasAddress} onClick={onCheck} sx={{ color: 'text.primary' }}>
      {label}
    </Button>
  );
  const row = { display: 'flex', flexDirection: { xs: 'column-reverse', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' }, gap: { xs: 0.5, sm: 1 }, mt: 3 };
  return (
    <>
      <Typography component="h3" variant="subtitle1" tabIndex={-1} sx={{ fontWeight: 600, mb: 1.5, outline: 'none' }}>First visit</Typography>
      {state === 'loading' && <Skeleton variant="rounded" height={88} />}
      {state === 'unread' && (
        <Box role="status" sx={{ p: 2, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
          <Typography variant="body2">{UNREAD}</Typography>
        </Box>
      )}
      {liveNow && <TagLiveCard events={first.events} />}
      {(state === 'sending' || state === 'silent') && <Box sx={{ mt: liveNow ? 2 : 0 }}><Proof pageViews={pageViews} live={live} line={line} /></Box>}
      {waiting && !liveNow && <Waiting pageViews={pageViews} line={line} hasAddress={hasAddress} onBack={onBack} siteUrl={siteUrl} wrongKey={wrongKey} />}
      {(state === 'sending' || state === 'silent') && <Views pageViews={pageViews} onNavigate={onNavigate} ws={ws} />}
      {/* Before a page view, a refused or failed check has nowhere else to say so. */}
      {!has && !waiting && line && <CheckRow line={line} rule="divider" />}

      {has ? (
        <Box sx={row}>
          <Button color="inherit" size="small" variant="text" onClick={onBack} sx={{ color: 'text.primary' }}>Back</Button>
          <Box sx={{ flex: 1, display: { xs: 'none', sm: 'block' } }} />
          {checkButton}
          {/* One filled button on screen: while "Connect your AI" stands under this card with its own, Home steps back. */}
          <Button size="small" variant={homeQuiet ? 'outlined' : 'contained'} onClick={onHome}>Go to Home</Button>
        </Box>
      ) : (
        <Box sx={row}>
          <Button size="small" variant="text" onClick={onHome} sx={{ color: 'text.secondary' }}>Go to Home</Button>
          <Box sx={{ flex: 1, display: { xs: 'none', sm: 'block' } }} />
          {!hasAddress && (
            <Typography variant="caption" sx={{ color: 'text.secondary', textAlign: 'center' }}>Add your site address first.</Typography>
          )}
          {checkButton}
        </Box>
      )}
    </>
  );
}

SetupVisit.propTypes = {
  busy: PropTypes.bool,
  check: PropTypes.object,
  checkFailed: PropTypes.bool,
  first: PropTypes.object,
  siteUrl: PropTypes.string,
  wrongKey: PropTypes.bool,
  checkRefused: PropTypes.bool,
  hasAddress: PropTypes.bool,
  homeQuiet: PropTypes.bool,
  live: PropTypes.object,
  onBack: PropTypes.func,
  onCheck: PropTypes.func,
  onHome: PropTypes.func,
  onNavigate: PropTypes.func,
  pageViews: PropTypes.object,
  ws: PropTypes.string,
};
