import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { ContentCard, Pill, RoomHeader, RoomSkeleton, RoomTable, StateCard } from '../kit';
import { VIEW_TIPS } from '../tips';
import { fmtDate, fmtTime } from '../format';
import { connectCall } from '../../../internals/connect-call';
import { ActionButton } from '../action';
import {
  RECHECK_DELAYS_MS, connectionState, processedLine, readSinceSubmit, reasonText, stateTone, stepsFor, submitOutcome, verdictLabel,
} from './indexing-logic';

// Indexing tab (owner decisions Q48/Q49, 2026-10-14): the site's sitemaps as
// Google reports them — Submitted, Read by Google, Processed — a Submit button
// that re-checks on its own, the stored URL Inspection facts, and a manual
// "Request indexing" link per page. Never "indexed": Google decides that.
// Design notes (Pageflows): Vercel's deploy rail for the three steps, Ahrefs'
// "Recheck status" banner for the after-submit state, Vercel's inline red
// field errors for a refusal, and the GitHub-app install's "exactly what
// access" line for the one permission upgrade.

const SITEMAPS = '/connect/google_search_console/sitemaps';
/** CVL-482 3.6 (owner Q8): the one link a row is pressed for is a tap target (≥44 px on a phone, 36 on a computer). */
const TAP_LINK = { display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 36 } };
const when = (iso) => (iso ? `${fmtDate(iso)}, ${fmtTime(iso)}` : null);

/** A card's own heading row: h2 left, a short source line right. */
function CardHead({ id, title, caption = null }) {
  return (
    <Stack direction="row" sx={{ px: 2, pt: 1.5, pb: 1, alignItems: 'baseline', flexWrap: 'wrap', columnGap: 2, rowGap: 0.25 }}>
      <Typography id={id} component="h2" variant="h6" sx={{ flexGrow: 1 }}>{title}</Typography>
      {caption ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>{caption}</Typography> : null}
    </Stack>
  );
}
CardHead.propTypes = { id: PropTypes.string.isRequired, title: PropTypes.string.isRequired, caption: PropTypes.string };

/** One step of the three: a dot (filled when done, ringed when current), its label and the time that proves it. */
function Step({ step, last, tone = 'success' }) {
  return (
    <Stack component="li" direction="row" spacing={1} sx={{ alignItems: 'flex-start', minWidth: 0, flex: { md: 1 }, position: 'relative', pb: { xs: last ? 0 : 1.25, md: 0 } }}>
      <Box aria-hidden sx={{
        width: 12, height: 12, mt: '4px', borderRadius: '50%', flexShrink: 0, border: '2px solid',
        borderColor: step.done ? `${tone}.main` : step.current ? 'primary.main' : 'divider',
        bgcolor: step.done ? `${tone}.main` : 'transparent',
      }} />
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: step.done || step.current ? 600 : 400, color: step.done || step.current ? 'text.primary' : 'text.secondary' }}>
          {step.label}<Box component="span" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{step.done ? ' — done' : ' — not yet'}</Box>
        </Typography>
        {step.at ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>{when(step.at)}</Typography> : null}
      </Box>
    </Stack>
  );
}
Step.propTypes = { step: PropTypes.object.isRequired, last: PropTypes.bool, tone: PropTypes.string };

function SitemapRow({ s }) {
  const line = processedLine(s);
  const tone = stateTone(s);
  return (
    <Box component="li" sx={{ px: 2, py: 1.5, borderBottom: '1px solid', borderColor: 'divider', listStyle: 'none' }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', flexWrap: 'wrap', rowGap: 0.5, mb: 1 }}>
        <Typography component="h3" variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{s.path}</Typography>
        {s.isIndex ? <Pill>Sitemap index</Pill> : null}
      </Stack>
      <Stack component="ol" direction={{ xs: 'column', md: 'row' }} spacing={{ xs: 0, md: 2 }} aria-label={`What Google reported for ${s.path}`} sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {stepsFor(s).map((st, i) => <Step key={st.key} step={st} last={i === 2} tone={st.key === 'processed' && (tone === 'error' || tone === 'warning') ? tone : 'success'} />)}
      </Stack>
      {line ? (
        <Typography variant="body2" sx={[{ mt: 1, color: tone === 'error' ? 'error.main' : tone === 'warning' ? 'warning.main' : 'text.secondary' },
          tone === 'error' ? (t) => t.applyStyles('dark', { color: t.vars ? t.vars.palette.error.light : t.palette.error.light }) : null]}>
          Google’s count: {line}
        </Typography>
      ) : null}
      {s.stage === 'submitted' && s.readAt ? (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>Google last read an earlier copy on {when(s.readAt)}.</Typography>
      ) : null}
    </Box>
  );
}
SitemapRow.propTypes = { s: PropTypes.object.isRequired };

/** The live line under the Submit button: what is happening now, and red when it went wrong. */
function Outcome({ outcome, onGrant }) {
  // Two live regions, always mounted, so a screen reader hears the text that arrives in them.
  const isError = outcome?.tone === 'error';
  const box = { px: 2, py: 1, borderBottom: '1px solid', borderColor: 'divider' };
  return (
    <>
      <Box role="status" aria-live="polite" sx={outcome && !isError ? box : {}}>
        {outcome && !isError ? <OutcomeText outcome={outcome} onGrant={onGrant} /> : null}
      </Box>
      <Box role="alert" sx={isError ? box : {}}>
        {isError ? <OutcomeText outcome={outcome} onGrant={onGrant} /> : null}
      </Box>
    </>
  );
}
Outcome.propTypes = { outcome: PropTypes.object, onGrant: PropTypes.func };

function OutcomeText({ outcome, onGrant }) {
  const isError = outcome.tone === 'error';
  return (
    <>
      <Typography variant="body2" sx={[{ color: isError ? 'error.main' : outcome.tone === 'success' ? 'success.main' : 'text.primary', fontWeight: 600 },
        isError ? (t) => t.applyStyles('dark', { color: t.vars ? t.vars.palette.error.light : t.palette.error.light }) : null]}>
        {outcome.text}
        {outcome.upgrade ? <> <Link component="button" type="button" onClick={onGrant} sx={{ fontWeight: 600, verticalAlign: 'baseline' }}>Grant once →</Link></> : null}
      </Typography>
      {outcome.detail ? <Typography variant="caption" sx={{ color: 'text.secondary' }}>{outcome.detail}</Typography> : null}
    </>
  );
}
OutcomeText.propTypes = { outcome: PropTypes.object.isRequired, onGrant: PropTypes.func };

function InspectionCard({ inspection, site, siteUrl }) {
  const pages = inspection?.pages ?? [];
  const home = siteUrl ? `https://search.google.com/search-console/inspect?resource_id=${encodeURIComponent(site)}&id=${encodeURIComponent(siteUrl)}` : null;
  const columns = [
    { key: 'url', label: 'Page', width: '44%', phone: false, title: (r) => r.url, render: (r) => r.url },
    { key: 'verdict', label: 'Google’s answer', width: '28%', phone: true, title: (r) => r.google_says ?? reasonText(r.reason) ?? '',
      render: (r) => { const v = verdictLabel(r.verdict); return <><Pill tone={v.tone}>{v.text}</Pill>{r.google_says ? <Box component="span" sx={{ color: 'text.secondary' }}>“{r.google_says}”</Box> : <Box component="span" sx={{ color: 'text.secondary' }}>{reasonText(r.reason)}</Box>}</>; } },
    { key: 'inspect', label: 'Manual step', width: '28%', phone: true,
      render: (r) => <Link href={r.inspect_url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} sx={TAP_LINK}>Request indexing in Search Console ↗<Box component="span" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}> for {r.url} (opens in a new tab)</Box></Link> },
  ];
  return (
    <ContentCard label="Pages Google checked">
      <CardHead id="indexing-pages-h" title="Pages Google checked" caption={inspection?.day ? `Google’s URL Inspection, from your crawl of ${fmtDate(inspection.day)}` : 'Google’s URL Inspection'} />
      <Typography variant="body2" sx={{ px: 2, pb: 1.5, color: 'text.secondary' }}>
        Requesting indexing is a manual step in Search Console, by Google’s design: Google offers no way to do it for you. Each link opens that page in Search Console’s URL Inspection, where you press Request indexing.
      </Typography>
      {pages.length ? (
        <RoomTable caption="Pages Google checked" columns={columns} rows={pages} rowKey="url" />
      ) : (
        <Box sx={{ px: 2, pb: 2 }}>
          <Typography variant="body2">No page checks yet. They arrive with your next crawl while Search Console is connected.</Typography>
          {home ? <Link href={home} target="_blank" rel="noopener noreferrer" sx={{ ...TAP_LINK, mt: 1 }}>Request indexing for your home page in Search Console ↗<Box component="span" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}> (opens in a new tab)</Box></Link> : null}
        </Box>
      )}
    </ContentCard>
  );
}
InspectionCard.propTypes = { inspection: PropTypes.object, site: PropTypes.string, siteUrl: PropTypes.string };

/**
 * The tab, given its read and the press state — pure enough to render in a
 * test without a network. The container below owns the calls and the timers.
 */
export function IndexingView({ read, feedpath, onFeedpath, onSubmit, onGrant, onRecheck, onConnect, busy = false, outcome = null, siteUrl = null }) {
  if (read.loading && !read.body) return <RoomSkeleton />;
  const header = (meta, actions = null) => <RoomHeader title="Indexing" tip={VIEW_TIPS.indexing} meta={meta} actions={actions} />;
  if (read.status !== 200 || !read.body || read.body.status !== 'ok') {
    const c = connectionState(read.body?.status ?? (read.status === 0 ? 'unavailable' : 'unavailable'));
    return (
      <Box>
        {header('Your sitemaps and Google’s page checks, from Search Console.')}
        <StateCard kind={c.action === 'retry' ? 'failed' : 'nothing'} title={c.title} text={c.text}
          action={c.action === 'retry' ? <Button variant="contained" onClick={onRecheck}>Try again</Button> : <Button variant="contained" onClick={onConnect}>Connect Search Console</Button>} />
      </Box>
    );
  }
  const d = read.body;
  const meta = `Search Console property ${d.site}${d.checked_at ? ` · ${d.source === 'stored' ? 'last reported' : 'checked'} ${when(d.checked_at)}` : ''}`;
  const readOnly = d.write_access === false;
  return (
    <Box>
      {/* CVL-482 3.6 (owner Q8): Re-check and Submit are Short presses — pressed at once, then a tick; a refused submit
          says Google's reason in the line under the form, with the one next step (Grant once →). */}
      {header(meta, <ActionButton kind="short" label="Re-check" busyLabel="Checking…" doneLabel="Checked" run={onRecheck} />)}
      <ContentCard label="Sitemaps">
        <CardHead id="indexing-sitemaps-h" title="Sitemaps" caption="As Google Search Console reports them" />
        <Box component="form" noValidate aria-label="Submit a sitemap to Google" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}
          sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', px: 2, pb: 1.5, borderBottom: '1px solid', borderColor: 'divider' }}>
          <TextField size="small" label="Sitemap address" value={feedpath} onChange={(e) => onFeedpath(e.target.value)}
              sx={{ flex: '1 1 260px', minWidth: 0 }} slotProps={{ htmlInput: { inputMode: 'url', spellCheck: false, autoComplete: 'off' } }} />
            <ActionButton kind="short" variant={readOnly ? 'outlined' : 'contained'} disabled={busy || !feedpath.trim()} label="Submit sitemap to Google"
              busyLabel="Submitting…" doneLabel="Submitted" run={onSubmit} sx={{ flex: { xs: '1 1 100%', sm: '0 0 auto' } }} />
        </Box>
        {readOnly && !outcome?.upgrade ? (
          <Box sx={{ px: 2, py: 1, borderBottom: '1px solid', borderColor: 'divider', bgcolor: 'action.hover' }}>
            <Typography variant="body2">
              Needs write access to Search Console. <Link component="button" type="button" onClick={onGrant} sx={{ fontWeight: 600, verticalAlign: 'baseline' }}>Grant once →</Link>
            </Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>Your connection can read Search Console but not submit sitemaps. Google asks you to allow it once; until you press Submit nothing is written.</Typography>
          </Box>
        ) : null}
        <Outcome outcome={outcome} onGrant={onGrant} />
        {d.source === 'stored' ? (
          <Typography variant="body2" sx={{ px: 2, py: 1, color: 'text.secondary', borderBottom: '1px solid', borderColor: 'divider' }}>
            Search Console did not answer just now, so this is what Google last reported{d.checked_at ? ` (${when(d.checked_at)})` : ''}.
          </Typography>
        ) : null}
        {d.sitemaps.length ? (
          <Box component="ul" aria-label="Your sitemaps" sx={{ m: 0, p: 0 }}>
            {d.sitemaps.map((s) => <SitemapRow key={s.path} s={s} />)}
          </Box>
        ) : (
          <Typography variant="body2" sx={{ px: 2, py: 1.5 }}>Google has no sitemap on file for this property yet. Put your sitemap’s address above and submit it.</Typography>
        )}
        <Typography variant="caption" component="p" sx={{ px: 2, py: 1, m: 0, color: 'text.secondary' }}>
          Submitting tells Google where your list of pages is. Google reads it on its own schedule, and reading a sitemap does not by itself put pages on Google.
        </Typography>
      </ContentCard>
      <InspectionCard inspection={d.inspection} site={d.site} siteUrl={siteUrl} />
    </Box>
  );
}
IndexingView.propTypes = {
  read: PropTypes.object.isRequired, feedpath: PropTypes.string.isRequired, onFeedpath: PropTypes.func, onSubmit: PropTypes.func, onGrant: PropTypes.func,
  onRecheck: PropTypes.func, onConnect: PropTypes.func, busy: PropTypes.bool, outcome: PropTypes.object, siteUrl: PropTypes.string,
};

/** SEO room — the Indexing screen. */
export default function Indexing({ ws, room, tick }) {
  const [read, setRead] = React.useState({ loading: true, status: null, body: null });
  const [feedpath, setFeedpath] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [outcome, setOutcome] = React.useState(null);
  const timer = React.useRef(null);
  const onBack = React.useRef(null);
  const alive = React.useRef(true);
  React.useEffect(() => () => {
    alive.current = false;
    clearTimeout(timer.current);
    if (onBack.current) window.removeEventListener('focus', onBack.current);
  }, []);

  const load = React.useCallback(async () => {
    setRead((r) => ({ ...r, loading: true }));
    const res = await connectCall(`${SITEMAPS}?ws=${encodeURIComponent(ws)}`);
    if (!alive.current) return false;
    setRead({ loading: false, status: res.status, body: res.body });
    if (res.body?.suggested) setFeedpath((f) => f || res.body.sitemaps?.[0]?.path || res.body.suggested);
    return res.status === 200 && res.body?.status === 'ok';
  }, [ws]);
  React.useEffect(() => { load(); }, [load, tick]);

  // One sitemap's fresh state into the list (after a submit, and on each re-check).
  const merge = (s) => setRead((r) => {
    if (!r.body || !s) return r;
    const list = r.body.sitemaps ?? [];
    const sitemaps = list.some((x) => x.path === s.path) ? list.map((x) => (x.path === s.path ? s : x)) : [s, ...list];
    return { ...r, body: { ...r.body, sitemaps } };
  });

  const recheck = (path, attempt) => {
    if (attempt >= RECHECK_DELAYS_MS.length) {
      setOutcome({ tone: 'neutral', text: 'Submitted. Google has not read it yet.', detail: 'That is normal: Google reads sitemaps on its own schedule. Press Re-check any time.' });
      return;
    }
    const wait = RECHECK_DELAYS_MS[attempt];
    setOutcome({ tone: 'success', text: 'Submitted. Google will read it soon.', detail: `Checking again in ${wait >= 60_000 ? `${wait / 60_000} min` : `${wait / 1000} s`}.` });
    timer.current = setTimeout(async () => {
      const res = await connectCall(`${SITEMAPS}?ws=${encodeURIComponent(ws)}&path=${encodeURIComponent(path)}`);
      if (!alive.current) return;
      const s = res.body?.sitemaps?.[0];
      if (s) merge(s);
      if (readSinceSubmit(s)) setOutcome({ tone: 'success', text: `Read by Google${s.readAt ? ` at ${when(s.readAt)}` : ''}.`, detail: s.stage === 'processed' ? 'Processed: Google’s counts are below.' : 'Google is processing it now.' });
      else recheck(path, attempt + 1);
    }, wait);
  };

  const submit = async () => {
    clearTimeout(timer.current);
    setBusy(true);
    setOutcome({ tone: 'neutral', text: 'Submitting…' });
    const res = await connectCall(`${SITEMAPS}/submit`, { method: 'POST', body: { ws, feedpath: feedpath.trim(), confirm: true } });
    if (!alive.current) return false;
    setBusy(false);
    const o = submitOutcome(res.status, res.body);
    if (o.tone !== 'success') { setOutcome(o); return false; }
    const s = res.body.sitemap;
    if (s) merge(s);
    if (readSinceSubmit(s)) setOutcome({ tone: 'success', text: 'Submitted. Google already read it.' });
    else recheck(res.body.feedpath ?? feedpath.trim(), 0);
    return true;
  };

  // The one permission upgrade: the same consent page Connections uses, opened
  // only when the person presses it. They finish in Google's tab; coming back
  // to this one re-reads.
  const grant = async () => {
    const res = await connectCall('/connect/google_search_console/link', { method: 'POST', body: { ws } });
    const url = res.body?.url;
    if (!(typeof url === 'string' && /^https:\/\//.test(url))) {
      setOutcome({ tone: 'error', text: 'The Search Console consent page could not be opened just now. Try again in a minute.' });
      return;
    }
    window.open(url, '_blank', 'noopener');
    setOutcome({ tone: 'neutral', text: 'Finish in the Google tab, then come back here.', detail: 'We read your access again when you return.' });
    if (onBack.current) window.removeEventListener('focus', onBack.current);
    onBack.current = () => { onBack.current = null; setOutcome(null); load(); };
    window.addEventListener('focus', onBack.current, { once: true });
  };

  return (
    <IndexingView read={read} feedpath={feedpath} onFeedpath={setFeedpath} onSubmit={submit} onGrant={grant} onRecheck={load}
      onConnect={() => { window.location.hash = `#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`; }} busy={busy} outcome={outcome} siteUrl={room?.site ?? null} />
  );
}
Indexing.propTypes = { ws: PropTypes.string.isRequired, room: PropTypes.object, tick: PropTypes.number };
