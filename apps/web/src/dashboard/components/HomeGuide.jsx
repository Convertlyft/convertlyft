import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Divider from '@mui/material/Divider';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import HelpRoundedIcon from '@mui/icons-material/HelpRounded';
import RadioButtonUncheckedRoundedIcon from '@mui/icons-material/RadioButtonUncheckedRounded';
import {
  INSTALL_WRONG_KEY,
  INSTALL_WRONG_KEY_COPY,
  INSTALL_WRONG_KEY_DETAIL,
} from '../../../../../packages/db/src/install-copy';
import { GET_STARTED as G } from '../../../../../packages/db/src/owner-words';
import { CONNECT_BASE } from '../internals/channels-logic';
import { aiConnected } from '../internals/connect-ai';
import { connectCall } from '../internals/connect-call';
import { firstDataState, eventLine, LIVE_POLL_MS } from '../internals/first-data';
import { firstDayFound, getStartedItems, searchConsoleLinked, setupFoot, setupItems, setupProgress } from '../internals/home-guide';
import { tagState } from '../internals/install-verify';
import { formatRoute } from '../internals/route';
import { SEVERITIES } from '../internals/severity';
import { useLiveJson } from '../internals/useLiveJson';
import { CopyButton } from './install/InstallCode';

/**
 * Home's setup (MVP-LAUNCH S7, owner decision D6), redesigned (app audit
 * 2026-09-30): the setup wizard's three steps in full only on the first day,
 * inside the first-day card; after that, one line at the foot of the page
 * until all three are done.
 *
 * "GET STARTED" (owner, 2026-11-12) is those three steps and the two connections
 * a new site wants next. In full on the first day; after it, a card over the
 * numbers until all five are done or the owner hides it, then the foot line.
 *
 * The decisions are in `internals/home-guide.js`; this file only reads and
 * draws. EVERY TICK IS RE-READ ON EVERY LOAD, and /install-verify is read ONCE
 * here for the page — the first-day choice, the setup steps and the install note
 * all use this one answer.
 *
 * Colour carries meaning (voice.md): green is "done" and nothing else. Not done
 * yet is neutral, and so is a read that failed. A site that has not sent
 * anything yet is not broken, so the first-day card is not red either.
 */

// data → the payload · failed → null · still out → undefined (home-guide.js).
const settled = ({ data, error }) => data ?? (error ? null : undefined);

/** The wizard's reads for one workspace, and /install-verify for the page.
 *  `pollVerify`: while the "Tag is live" card stands over a first-day page,
 *  /install-verify is re-read every 5 s (its "nothing yet" lifetime) so the
 *  numbers take over as soon as it counts a real visit.
 *  `more`: also read the two connections of "Get started" — once per load, and only while that list is on screen. */
export function useSetup(ws, { pollVerify = false, more = false } = {}) {
  const verifyRead = useLiveJson(ws ? `/install-verify?ws=${ws}` : null, { every: pollVerify ? 5_000 : 0 });
  const verify = settled(verifyRead);
  // The address (Your site) and the page views (First visit) — the wizard's own two reads.
  const tag = settled(useLiveJson(ws ? `${CONNECT_BASE}/connect/install/tag?ws=${ws}` : null));
  const pageViews = settled(useLiveJson(ws ? `/latest-page-views?ws=${ws}` : null));
  // The site itself is read only when no event has ever reached us — events,
  // the owner's own included (CVL-500), already prove the tag is there.
  const lookAtSite = ws && verify !== undefined && verify?.last_event_at == null && tagState(verify) !== 'own_visits_only';
  const detect = settled(useLiveJson(lookAtSite ? `${CONNECT_BASE}/connect/install/detect?ws=${ws}` : null));
  const reads = { ws, tag, verify, detect, pageViews };
  const items = setupItems(reads);
  // Google Search Console from /connections, the data server's 30-second cache (never /connect/channels on Home).
  const gscRead = useLiveJson(more && ws ? `/connections?ws=${ws}` : null);
  const gsc = gscRead.data ? searchConsoleLinked(gscRead.data) : gscRead.error ? null : undefined;
  const ai = useAiApp(more ? ws : null);
  const started = more ? getStartedItems({ ...reads, ai, gsc }) : items;
  const siteUrl = typeof tag?.site_url === 'string' && tag.site_url.trim() !== '' ? tag.site_url : null;
  // CVL-500 A: THIS site's line, for the wrong-key card's one button (the tag read's, else detect's — as Install).
  const snippet = tag?.snippet ?? detect?.snippet ?? null;
  return { verify, items, started, siteUrl, snippet, recheck: verifyRead.retry };
}

/** Is an AI app connected (connect-ai.js)? undefined while out, null when the read failed. One read per workspace. */
function useAiApp(ws) {
  const [ai, setAi] = React.useState(undefined);
  React.useEffect(() => {
    let live = true;
    setAi(undefined);
    if (ws) connectCall(`/api/tokens?ws=${ws}`).then((res) => live && setAi(aiConnected(res)));
    return () => {
      live = false;
    };
  }, [ws]);
  return ai;
}

/**
 * HOME-FIRST-DATA-LIVE (docs/design/HOME-FIRST-DATA-LIVE-2026-10-15.md): /install-live every
 * 2 s, only while the first-day card or the "Tag is live" card is on screen (and, through
 * useLiveJson, only while the tab is visible). Any visitor flips it, the owner's own included.
 * Nothing is stored: "saw it empty" lives in this tab, per workspace.
 */
export function useFirstData(ws, { firstDay, dismissed }) {
  const saw = React.useRef({ ws: null, empty: false });
  if (saw.current.ws !== ws) saw.current = { ws, empty: false };
  const on = Boolean(ws) && !dismissed && (firstDay || saw.current.empty);
  const read = settled(useLiveJson(on ? `/install-live?ws=${ws}` : null, { every: LIVE_POLL_MS }));
  if (on && read?.events?.length === 0) saw.current.empty = true;
  // A first-day page is "empty" by its own reports' count, so any event on it is the first one.
  const state = on ? firstDataState({ sawEmpty: saw.current.empty || firstDay, read }) : 'none';
  return { state, events: state === 'live' ? read.events : [] };
}

/** The moment it worked: green, the newest events as they arrive, and Dismiss. */
export function TagLiveCard({ events, onDismiss }) {
  const own = events.length > 0 && events.every((e) => e.own);
  return (
    <Card
      variant="outlined"
      component="section"
      role="status"
      aria-label="Tag is live"
      sx={{ borderColor: SEVERITIES.win.line, bgcolor: SEVERITIES.win.wash }}
    >
      <CardContent>
        <Stack direction="row" sx={{ gap: 1, alignItems: 'center' }}>
          <CheckCircleRoundedIcon fontSize="small" sx={{ color: SEVERITIES.win.ink }} />
          <Typography component="h2" variant="h6" sx={{ color: SEVERITIES.win.ink }}>
            Tag is live
          </Typography>
        </Stack>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: 560 }}>
          {own
            ? 'Your own visit just reached us. Your own visits are left out of reports, so your numbers start with your first visitor.'
            : 'Your site is sending. New events show here as they arrive.'}
        </Typography>
        <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0, mt: 1.5 }}>
          {events.map((e, i) => (
            <Typography component="li" variant="body2" key={`${i}-${e.key}-${e.path}`} sx={{ py: 0.25 }}>
              {eventLine(e)}
            </Typography>
          ))}
        </Box>
        {onDismiss ? (
          <Button color="inherit" size="small" onClick={onDismiss} sx={{ mt: 1 }}>
            Dismiss
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

TagLiveCard.propTypes = {
  events: PropTypes.array.isRequired,
  onDismiss: PropTypes.func,
};

/** "Get started · 2 of 5 done", or "Setup · 2 of 3 done" when only the wizard's three are listed. */
const startedHead = (items, progress) => {
  const name = items.length > 3 ? G.title : 'Setup';
  if (items.some((i) => i.pending)) return `${name} · Checking…`;
  return `${name} · ${progress.done} of ${progress.total} done${progress.unchecked ? ` · ${progress.unchecked} we couldn’t check just now` : ''}`;
};

const ICON = {
  true: <CheckCircleRoundedIcon fontSize="small" sx={{ color: SEVERITIES.win.ink }} />,
  false: <RadioButtonUncheckedRoundedIcon fontSize="small" sx={{ color: 'text.disabled' }} />,
  null: <HelpRoundedIcon fontSize="small" sx={{ color: 'text.disabled' }} />,
};

/**
 * The rows of "Get started". One next step at a time: only the first row not done yet offers its link — and says
 * what it gives (`pitch`) where it is a connection. `quiet`: a row whose step the card around it already offers.
 */
export function GetStartedList({ items, quiet = null }) {
  const next = items.find((i) => i.done === false)?.id;
  return (
    <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0, mt: 1 }}>
      {items.map((item) => {
        const open = item.id === next && item.id !== quiet;
        return (
          <Box
            component="li"
            key={item.id}
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '24px 1fr', sm: '24px 240px 1fr' },
              columnGap: 1.5,
              alignItems: 'center',
              py: 1,
              borderTop: 1,
              borderColor: 'divider',
              '&:first-of-type': { borderTop: 0 },
            }}
          >
            <Box sx={{ display: 'flex' }}>{item.pending ? ICON.null : ICON[item.done]}</Box>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {item.label}
            </Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', gridColumn: { xs: '2', sm: 'auto' } }}>
              {open && item.pitch ? item.pitch : item.status}
              {open && item.act ? (
                <>
                  {' · '}
                  <Link href={item.act.href} underline="always" sx={{ color: 'text.primary', '&::after': { content: '""', position: 'absolute', left: 0, right: 0, top: -12, bottom: -12 } }}>
                    {item.act.short ?? item.act.label} ›
                  </Link>
                </>
              ) : null}
            </Typography>
          </Box>
        );
      })}
    </Box>
  );
}

GetStartedList.propTypes = { items: PropTypes.array.isRequired, quiet: PropTypes.string };

/**
 * "Get started" as a card, under "Tag is live" on a new site's Home: until all five are done, or Hide. Its rows say
 * "Checking…" while a read is out, so the card holds its place instead of pushing the page down when the reads answer.
 * Once the numbers are the page, the same five are one line at its foot (SetupFoot): the answer stays on top.
 */
export function GetStartedCard({ items, onHide }) {
  const progress = setupProgress(items);
  if (progress.allDone) return null;
  return (
    <Card variant="outlined" component="section" aria-label={G.title}>
      <CardContent>
        <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography component="h2" variant="subtitle2" sx={{ fontWeight: 600, flex: 1, minWidth: 0 }}>
            {startedHead(items, progress)}
          </Typography>
          <Button color="inherit" size="small" onClick={onHide}>
            {G.hide}
          </Button>
        </Stack>
        <GetStartedList items={items} />
      </CardContent>
    </Card>
  );
}

GetStartedCard.propTypes = { items: PropTypes.array.isRequired, onHide: PropTypes.func };

/**
 * A workspace that has never received anything: one neutral card, the button
 * that installs the tag (Install), "Check again", and the wizard's three steps.
 */
export function FirstDayCard({ ws, items, verify, siteUrl = null, snippet = null, onRecheck }) {
  const [checked, setChecked] = React.useState(false);
  const progress = setupProgress(items);
  // "Check again" re-reads /install-verify; once it answers, say what it found (CVL-500: own visits included).
  const found = firstDayFound(verify, checked);
  const missing = items.some((i) => i.id === 'tag' && i.missing);
  // CVL-500 A: a tag with another site's key is on the homepage. One next step — replace it — and no "open your
  // site and it counts": a visit with that tag never reaches this site.
  const wrong = items.some((i) => i.id === 'tag' && i.wrongKey);
  let host = null;
  try {
    host = siteUrl ? new URL(siteUrl).host : null;
  } catch {
    host = null;
  }
  return (
    <Card variant="outlined" component="section" aria-label="First day">
      <CardContent>
        <Typography component="h2" variant="h6">
          No visits have reached us yet
        </Typography>
        {wrong ? (
          <>
            <Typography variant="body2" sx={{ color: SEVERITIES.broken.ink, fontWeight: 600, mt: 1 }}>
              {INSTALL_WRONG_KEY}
            </Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: 560 }}>
              {INSTALL_WRONG_KEY_DETAIL}
            </Typography>
          </>
        ) : (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: 560 }}>
            Add the tag to your site, then open your site in a new tab. This page updates by itself the moment the first
            visit arrives, and your own visit counts for this check.
          </Typography>
        )}
        {missing ? (
          <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink, fontWeight: 600, mt: 1 }}>
            We read your homepage and did not find your tag.
          </Typography>
        ) : null}
        <Stack direction="row" sx={{ gap: 1, mt: 2, alignItems: 'center', flexWrap: 'wrap' }}>
          {wrong && snippet ? (
            <CopyButton text={snippet} label={INSTALL_WRONG_KEY_COPY} variant="contained" />
          ) : wrong ? (
            // The line was not read just now: Install prints it, with the same Copy.
            <Button variant="contained" size="small" component="a" href={formatRoute({ page: 'install', ws }, {})}>
              {INSTALL_WRONG_KEY_COPY}
            </Button>
          ) : (
            <Button variant="contained" size="small" component="a" href={formatRoute({ page: 'setup', ws }, {})}>
              Add the tag
            </Button>
          )}
          {host && !wrong ? (
            <Button variant="outlined" size="small" component="a" href={siteUrl} target="_blank" rel="noopener">
              Open {host} ↗
            </Button>
          ) : null}
          <Button
            size="small"
            onClick={() => {
              setChecked(true);
              onRecheck?.();
            }}
          >
            Check again
          </Button>
          {found ? (
            <Typography variant="caption" role="status" sx={{ color: 'text.secondary' }}>
              {found}
            </Typography>
          ) : null}
        </Stack>
        {/* PageFlows A7: what good looks like, on labelled demo data, never inside this workspace. */}
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1.5 }}>
          While you wait:{' '}
          <Link href="/try" target="_blank" rel="noopener">walk through the demo</Link>, a fictional store on demo data.
        </Typography>
        <Divider sx={{ my: 2 }} />
        <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>{startedHead(items, progress)}</Typography>
        {/* The card's own button adds the tag, so that row carries no second link. */}
        <GetStartedList items={items} quiet="tag" />
      </CardContent>
    </Card>
  );
}

FirstDayCard.propTypes = {
  items: PropTypes.array.isRequired,
  onRecheck: PropTypes.func,
  siteUrl: PropTypes.string,
  snippet: PropTypes.string,
  verify: PropTypes.object,
  ws: PropTypes.string,
};

/**
 * After the first day: "Setup: 2 of 3 done · Add your site ›", gone at 3 of 3 — or, with the two connections,
 * "Get started: 4 of 5 done · Connect your AI ›". `onHide`: offers Hide, for a line of optional steps only.
 */
export function SetupFoot({ items, onHide = null }) {
  const parts = setupFoot(items);
  if (!parts) return null;
  return (
    <Typography variant="body2" sx={{ color: 'text.secondary', mt: 3 }}>
      {parts.map((p, i) =>
        p.href ? (
          <Link key={i} href={p.href} underline="always" sx={{ color: 'text.primary' }}>
            {p.text}
          </Link>
        ) : (
          <React.Fragment key={i}>{p.text}</React.Fragment>
        ),
      )}
      {onHide ? (
        <>
          {' · '}
          <Link component="button" type="button" onClick={onHide} underline="always" sx={{ color: 'text.secondary', font: 'inherit', verticalAlign: 'baseline' }}>
            {G.hide}
          </Link>
        </>
      ) : null}
    </Typography>
  );
}

SetupFoot.propTypes = { items: PropTypes.array.isRequired, onHide: PropTypes.func };
