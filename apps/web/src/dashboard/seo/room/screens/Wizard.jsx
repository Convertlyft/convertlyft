import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { StateCard } from '../kit';
import CrawlPrice from '../CrawlPrice';
import { countOf, fmtNum, fmtVol } from '../format';
import { roomAction, sayRefusal, useRoomRead } from '../api';
import { ActionButton } from '../action';
import { refreshSeoJson } from '../../seoApi';
import { guessCountry, MARKET_COUNTRIES } from '../../market-guess';
import { SEO_ROOM as W, SEO_SETUP as T } from '../../../../../../../packages/db/src/owner-words';
import { CRAWL_DEFAULT, CRAWL_PAGE_STEPS } from '../../../../../seo-crawl-defaults.mjs';
import { nextStep, setupProgress } from '../setup-state';

export const STEPS = ['Site', 'Search Console', 'Crawl', 'Keywords', 'Competitors'];
const MARKS = ['①', '②', '③', '④', '⑤'];

export const hostOf = (site) => String(site ?? '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');

/** The top 20 money keywords from Search Console, pre-ticked (PRD §2 step ④). */
export function preChecked(rows = []) {
  return new Set(rows.filter((r) => r.money).slice(0, 20).map((r) => r.keyword));
}

function Stepper({ step, done = [] }) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 2, flexWrap: 'wrap', rowGap: 0.5 }} aria-label={`Step ${step} of 5`}>
      {STEPS.map((s, i) => (
        <React.Fragment key={s}>
          {i > 0 ? <Box aria-hidden sx={{ width: 16, borderTop: '1px solid', borderColor: 'divider' }} /> : null}
          <Typography variant="body2" aria-current={i + 1 === step ? 'step' : undefined} sx={{ fontWeight: i + 1 === step ? 700 : 400, color: i + 1 <= step ? 'text.primary' : 'text.secondary' }}>
            {/* CVL-500 B: a step whose work is already there carries a tick, not its number. */}
            {done[i] && i + 1 !== step ? '✓' : MARKS[i]} {s}
          </Typography>
        </React.Fragment>
      ))}
    </Stack>
  );
}
Stepper.propTypes = { step: PropTypes.number.isRequired, done: PropTypes.arrayOf(PropTypes.bool) };

/**
 * S4 (owner rulings 2026-10-15 Q1–Q3, layout approved): where customers are and how they search.
 * The country is filled from the address with its reason; phones are the highlighted choice and
 * computers a quieter, still clickable one, each with one plain line; the brand name is filled from
 * the domain. Every answer saves the moment it is picked (wizard-step payload), so leaving to
 * Settings or Search Console loses nothing; Continue confirms the market.
 */
function DeviceCard({ value, selected, title, why, recommended = false, onPick }) {
  return (
    <Box component="label" sx={{
      flex: 1, minWidth: 0, minHeight: 112, p: 2, borderRadius: 2, cursor: 'pointer', display: 'flex', gap: 1.5, alignItems: 'flex-start',
      border: '1px solid', borderColor: selected ? 'primary.main' : 'divider', bgcolor: selected ? 'action.selected' : 'transparent',
      opacity: selected || recommended ? 1 : 0.6, transition: 'opacity 120ms', '&:hover, &:focus-within': { opacity: 1 },
    }}>
      <Radio value={value} checked={selected} onChange={() => onPick(value)} slotProps={{ input: { 'aria-label': title } }} sx={{ p: 0, mt: 0.25 }} />
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.5 }}>
          <Typography sx={{ fontWeight: 600 }}>{title}</Typography>
          {recommended ? <Chip size="small" label={W.recommended} color="primary" variant="outlined" /> : null}
        </Stack>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{why}</Typography>
      </Box>
    </Box>
  );
}
DeviceCard.propTypes = { value: PropTypes.string.isRequired, selected: PropTypes.bool, title: PropTypes.string.isRequired, why: PropTypes.string.isRequired, recommended: PropTypes.bool, onPick: PropTypes.func.isRequired };

/* [removed when published: a note that named a real site or a private business detail] */
export const brandFromDomain = (domain) => String(domain ?? '').split('.')[0].replace(/[-_]+/g, ' ').trim();

function StepSite({ ws, room, onDone }) {
  const ctx = room.context ?? {};
  const primary = (room.markets ?? []).find((m) => m.primary) ?? room.markets?.[0];
  const { data: rank } = useRoomRead('rank', ws, {});
  const domain = hostOf(room.site);
  const guess = guessCountry(room.site);
  const [loc, setLoc] = React.useState(primary?.locationCode ?? guess?.code ?? '');
  const [city, setCity] = React.useState(ctx.city ?? '');
  const [device, setDevice] = React.useState(ctx.device ?? primary?.device ?? 'mobile');
  const [brand, setBrand] = React.useState(ctx.brandTerms?.length ? ctx.brandTerms : (brandFromDomain(domain) ? [brandFromDomain(domain)] : []));
  const [term, setTerm] = React.useState('');
  // Saved as picked: the step's answers, without moving the wizard on.
  const keep = (patch) => {
    const next = { brandTerms: brand, city, device, ...patch };
    void roomAction('wizard-answers', ws, { payload: next });
  };
  const add = () => { const t = term.trim(); if (t && !brand.includes(t)) { const b = [...brand, t]; setBrand(b); keep({ brandTerms: b }); } setTerm(''); };
  const save = async () => {
    const markets = rank?.markets ?? [];
    const market = markets.find((m) => m.locationCode === Number(loc) && m.device === device);
    // CVL-482 3.6 (inventory: MISLEADING on a device change): a new phone (or computer) market for the same country
    // takes the tracked searches of the one it replaces as primary, so none is left behind on a market no longer used.
    const before = markets.find((m) => m.locationCode === Number(loc)) ?? markets.find((m) => m.primary);
    const base = { location_code: Number(loc), language_code: 'en', device };
    const t = await roomAction('set-rank-targets', ws, { ...base, domain, keywords: market?.keywords ?? before?.keywords ?? [], depth: 100 });
    if (!t.ok || t.body?.status === 'limit_reached') return sayRefusal('store the market', { ...t, reason: t.reason ?? t.body?.reason ?? 'Your plan does not allow another market.' });
    const p = await roomAction('set-primary-market', ws, base);
    if (!p.ok) return sayRefusal('make it your primary market', p);
    const r = await roomAction('wizard-step', ws, { step: 1, payload: { brandTerms: brand, city, device } });
    if (!r.ok) return sayRefusal('save this step', r);
    onDone();
    return true;
  };
  const countryReason = !primary && guess && Number(loc) === guess.code ? `${W.pickedFromAddress} (${guess.tld})` : null;
  return (
    <Stack spacing={2.5}>
      <Typography component="h2" variant="h6">{W.whereSearch}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField select size="small" label={W.customersIn} value={loc} onChange={(e) => setLoc(Number(e.target.value))} sx={{ minWidth: { sm: 280 } }}
          helperText={countryReason ?? (loc ? ' ' : W.pickCountry)}>
          {MARKET_COUNTRIES.map((c) => <MenuItem key={c.code} value={c.code} sx={{ '&&': { minHeight: { xs: 44, sm: 36 } } }}>{c.label}</MenuItem>)}
        </TextField>
        <TextField size="small" label="City (optional)" value={city} onChange={(e) => setCity(e.target.value)} onBlur={() => keep({ city })} helperText=" " />
      </Stack>
      <Box>
        <Typography component="h3" sx={{ fontWeight: 600, mb: 1 }}>{W.howSearch}</Typography>
        <RadioGroup value={device} aria-label={W.howSearch}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <DeviceCard value="mobile" selected={device === 'mobile'} title={W.onPhones} why={W.onPhonesWhy} recommended onPick={(v) => { setDevice(v); keep({ device: v }); }} />
            <DeviceCard value="desktop" selected={device === 'desktop'} title={W.onComputers} why={W.onComputersWhy} onPick={(v) => { setDevice(v); keep({ device: v }); }} />
          </Stack>
        </RadioGroup>
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>{W.changeAnytime}</Typography>
      </Box>
      <Box>
        <Typography component="h3" sx={{ fontWeight: 600 }}>{W.brandNames}</Typography>
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 1 }}>({W.brandNamesWhy})</Typography>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', rowGap: 1, mb: 1 }}>
          {brand.map((b) => <Chip key={b} label={b} size="small" onDelete={() => { const n = brand.filter((x) => x !== b); setBrand(n); keep({ brandTerms: n }); }} />)}
        </Stack>
        <Stack direction="row" spacing={1}>
          <TextField size="small" label="+ add another" value={term} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
          <Button onClick={add}>Add</Button>
        </Stack>
      </Box>
      <Box sx={{ textAlign: 'right' }}>
        {/* CVL-881: a grey Continue says what it waits for. */}
        {domain && !loc ? <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>{W.countryNeeded}</Typography> : null}
        <ActionButton kind="short" variant="contained" size="medium" label="Continue →" run={save} disabled={!domain || !loc} />
      </Box>
    </Stack>
  );
}
StepSite.propTypes = { ws: PropTypes.string.isRequired, room: PropTypes.object.isRequired, onDone: PropTypes.func.isRequired, toast: PropTypes.func.isRequired };


function StepConsole({ ws, onDone }) {
  const [tick, setTick] = React.useState(0);
  const { data } = useRoomRead('connections', ws, {}, tick);
  const gsc = (data?.connections ?? []).find((c) => c.provider === 'google_search_console');
  const next = async () => {
    const r = await roomAction('wizard-step', ws, { step: 2 });
    if (!r.ok) return sayRefusal('save this step', r);
    onDone();
    return true;
  };
  // CVL-482 3.6 (inventory: BROKEN ≤120 s): Recheck reads past the service's 2-minute cache, so a connection just made shows.
  const recheck = async () => { await refreshSeoJson('connections', ws); setTick((t) => t + 1); };
  return (
    <Stack spacing={2}>
      <Typography component="h2" variant="h6">Search Console</Typography>
      <Typography variant="body2">{gsc?.status === 'connected' ? `Connected · ${gsc.assetLabel ?? gsc.assetRef ?? 'property chosen'}` : 'Not connected'}</Typography>
      <Stack sx={{ alignItems: 'center' }} direction="row" spacing={1}>
        <Button variant="contained" href={`#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console&return=seo-setup`}>{gsc?.status === 'connected' ? 'Manage connection' : 'Connect Search Console'}</Button>
        <ActionButton kind="short" variant="contained" size="medium" label="Recheck" busyLabel="Checking…" doneLabel="Checked" run={recheck} />
        <Box sx={{ flexGrow: 1 }} />
        <Link component="button" type="button" onClick={next} sx={{ minHeight: { xs: 44, sm: 36 } }}>Skip for now</Link>
        {gsc?.status === 'connected' ? <ActionButton kind="short" variant="contained" size="medium" label="Continue →" run={next} /> : null}
      </Stack>
    </Stack>
  );
}
StepConsole.propTypes = { ws: PropTypes.string.isRequired, onDone: PropTypes.func.isRequired };

const DAY_MS = 86_400_000;

/** CVL-500 A: the room's newest crawl (`lastCrawl`, GET /seo/room) started less than 24 hours before `now`. */
export function crawlRanRecently(lastCrawl, now = Date.now()) {
  const at = Date.parse(lastCrawl?.startedAt ?? '');
  return Number.isFinite(at) && now - at < DAY_MS;
}

/** "Crawl ran today at 09:12. Start another?" — today or yesterday, HH:MM, in the viewer's local time; "started"
 *  while it is still running. Only said for a crawl under 24 hours old, so the day is one of the two. */
export function crawlRanLine(lastCrawl, now = Date.now()) {
  const at = new Date(lastCrawl.startedAt);
  const hm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const day = at.toDateString() === new Date(now).toDateString() ? 'today' : 'yesterday';
  return (lastCrawl.status === 'running' ? T.crawlStartedAt : T.crawlRanAt).replace('{when}', `${day} at ${hm}`);
}

function StepCrawl({ ws, room, onDone, toast }) {
  const ctx = room.context ?? {};
  const [schedule, setSchedule] = React.useState(ctx.crawlSchedule ?? CRAWL_DEFAULT.schedule);
  const [maxPages, setMaxPages] = React.useState(ctx.crawlMaxPages ?? CRAWL_DEFAULT.maxPages);
  // CVL-500 A: a crawl in the last 24 hours (setup's own first one, usually) leaves this unticked, so Continue does not
  // start (and bill) a second crawl the same day; the owner can still tick it. No recent crawl: ticked, as before.
  const recent = crawlRanRecently(room.lastCrawl);
  const [start, setStart] = React.useState(!recent);
  // The room read may answer after this step first drew: follow it once it does, unless the owner already chose.
  const touched = React.useRef(false);
  React.useEffect(() => { if (!touched.current) setStart(!recent); }, [recent]);
  const next = async () => {
    const r = await roomAction('set-crawl-schedule', ws, { schedule, maxPages, sources: ['sitemap', 'links'] });
    if (!r.ok) return sayRefusal('save the crawl schedule', r);
    if (start) {
      const c = await roomAction('run-audit', ws, { max_crawl_pages: maxPages });
      // CVL-482 3.6 (inventory: MISLEADING): a refused crawl answers 200 {status:'refused'}; it says so, and setup waits.
      if (!c.ok || c.body?.status === 'refused') return sayRefusal('start the first crawl', { ...c, reason: c.reason ?? c.body?.reason ?? T.crawlNotStarted });
      toast(T.crawlStarted);
    }
    const w = await roomAction('wizard-step', ws, { step: 3 });
    if (!w.ok) return sayRefusal('save this step', w);
    onDone();
    return true;
  };
  return (
    <Stack spacing={2}>
      <Typography component="h2" variant="h6">Crawl schedule</Typography>
      <RadioGroup row value={schedule} onChange={(e) => { setSchedule(e.target.value); void roomAction('set-crawl-schedule', ws, { schedule: e.target.value, maxPages, sources: ['sitemap', 'links'] }); }} aria-label="How often">
        <FormControlLabel value="weekly" control={<Radio />} label="Weekly" />
        <FormControlLabel value="daily" control={<Radio />} label="Daily" />
        <FormControlLabel value="monthly" control={<Radio />} label="Monthly" />
      </RadioGroup>
      <TextField select size="small" label="Pages up to" value={maxPages} onChange={(e) => { setMaxPages(Number(e.target.value)); void roomAction('set-crawl-schedule', ws, { schedule, maxPages: Number(e.target.value), sources: ['sitemap', 'links'] }); }} sx={{ maxWidth: 200 }}>
        {CRAWL_PAGE_STEPS.map((n) => <MenuItem key={n} value={n} sx={{ '&&': { minHeight: { xs: 44, sm: 36 } } }}>{fmtNum(n)}</MenuItem>)}
      </TextField>
      {recent ? <Typography variant="body2" data-crawl-ran="">{crawlRanLine(room.lastCrawl)}</Typography> : null}
      <FormControlLabel
        control={<Checkbox checked={start} onChange={(e) => { touched.current = true; setStart(e.target.checked); }} />}
        label={recent ? T.crawlStartAnother : 'Start the first crawl now'}
      />
      {start ? <CrawlPrice maxPages={maxPages} pagesLeft={room?.pagesLeft ?? null} /> : null}
      <Box sx={{ textAlign: 'right' }}><ActionButton kind="short" variant="contained" size="medium" label="Continue →" run={next} /></Box>
    </Stack>
  );
}
StepCrawl.propTypes = StepSite.propTypes;

function StepKeywords({ ws, onDone, toast }) {
  const [tab, setTab] = React.useState('gsc');
  const { data } = useRoomRead('keywords', ws, { room: 1, source: 'gsc', sort: 'gsc' });
  const rows = data?.rows ?? [];
  const [picked, setPicked] = React.useState(null);
  const sel = picked ?? preChecked(rows);
  const [manual, setManual] = React.useState('');
  const next = async () => {
    const list = tab === 'gsc' ? [...sel] : manual.split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (list.length) {
      const r = await roomAction('track-keywords', ws, { keywords: list });
      // CVL-482 3.6: a plan's limit says its own sentence (roomReason reads body.reason), in the banner.
      if (!r.ok) return sayRefusal(`track ${countOf(list.length, 'keyword')}`, r);
      toast(`Added ${countOf(list.length, 'keyword')} to tracking`);
    }
    const w = await roomAction('wizard-step', ws, { step: 4 });
    if (!w.ok) return sayRefusal('save this step', w);
    onDone();
    return true;
  };
  const toggle = (k) => { const n = new Set(sel); if (n.has(k)) n.delete(k); else n.add(k); setPicked(n); };
  return (
    <Stack spacing={2}>
      <Typography component="h2" variant="h6">Starting keywords</Typography>
      <Tabs value={tab} onChange={(_, v) => setTab(v)}>
        {/* CVL-482 3.6 (owner Q8): the tap rule (44 px on a phone, 36 on a computer) for the two tabs too. */}
        <Tab value="gsc" label="From Search Console" sx={{ textTransform: 'none', '&&': { minHeight: { xs: 44, sm: 36 } } }} />
        <Tab value="manual" label="Add manually" sx={{ textTransform: 'none', '&&': { minHeight: { xs: 44, sm: 36 } } }} />
      </Tabs>
      {tab === 'gsc' ? (rows.length === 0 ? (
        <StateCard kind="waiting" title="Keywords appear after the first crawl" text="Search Console queries and crawl topics land here once the first crawl finishes. You can finish setup now; tracking fills in later." />
      ) : (
        <Box sx={{ maxHeight: 320, overflowY: 'auto' }}>
          {rows.map((r) => (
            <Stack key={r.keyword} direction="row" sx={{ alignItems: 'center', height: 36, fontSize: 13, borderBottom: '1px solid', borderColor: 'divider' }}>
              <Checkbox size="small" checked={sel.has(r.keyword)} onChange={() => toggle(r.keyword)} slotProps={{ input: { 'aria-label': `Track ${r.keyword}` } }} />
              <Box sx={{ flexGrow: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.keyword}</Box>
              <Box sx={{ width: 80, textAlign: 'right' }}>{fmtVol(r.volume)}</Box>
              <Box sx={{ width: 80, textAlign: 'right' }}>{r.gscAvgPosition ?? '—'}</Box>
            </Stack>
          ))}
        </Box>
      )) : (
        <TextField multiline minRows={6} label="One keyword per line" value={manual} onChange={(e) => setManual(e.target.value)} />
      )}
      <Stack sx={{ alignItems: 'center' }} direction="row">
        <Typography variant="body2" sx={{ flexGrow: 1 }}>{tab === 'gsc' ? `${fmtNum(sel.size)} selected to track` : ''}</Typography>
        <ActionButton kind="short" variant="contained" size="medium" label="Continue →" run={next} />
      </Stack>
    </Stack>
  );
}
StepKeywords.propTypes = { ws: PropTypes.string.isRequired, onDone: PropTypes.func.isRequired, toast: PropTypes.func.isRequired };

function StepCompetitors({ ws, onDone }) {
  const { data } = useRoomRead('competitors', ws, { room: 1, lane: 'business' });
  const rows = (data?.rows ?? []).filter((r) => r.qualifies || r.state === 'pinned');
  const [ticked, setTicked] = React.useState(null);
  const sel = ticked ?? new Set(rows.slice(0, 3).map((r) => r.domain));
  const [extra, setExtra] = React.useState('');
  const finish = async () => {
    const pins = [...sel, ...(extra.trim() ? [hostOf(extra.trim())] : [])];
    // CVL-482 3.6 (inventory: MISLEADING on cap): one banner for a refused pin, its own reason, and setup waits.
    for (const domain of pins) {
      const r = await roomAction('set-competitor-state', ws, { domain, state: 'pinned' });
      if (!r.ok) return sayRefusal(`pin ${domain}`, { ...r, body: { ...r.body, next: r.body?.next ?? T.pinsNext } });
    }
    const w = await roomAction('wizard-step', ws, { step: 6 });
    if (!w.ok) return sayRefusal('finish setup', w);
    onDone();
    return true;
  };
  const toggle = (d) => { const n = new Set(sel); if (n.has(d)) n.delete(d); else n.add(d); setTicked(n); };
  return (
    <Stack spacing={2}>
      <Typography component="h2" variant="h6">Competitors</Typography>
      {rows.length === 0 ? (
        <StateCard kind="waiting" title="Competitors appear once rank checks land" text="They are found in the search results your site competes in. Finish now; the top three are used automatically when they arrive." />
      ) : rows.map((r) => (
        <Stack key={r.domain} direction="row" sx={{ alignItems: 'center', minHeight: 44, borderBottom: '1px solid', borderColor: 'divider' }}>
          <Checkbox size="small" checked={sel.has(r.domain)} onChange={() => toggle(r.domain)} slotProps={{ input: { 'aria-label': `Use ${r.domain}` } }} />
          <Box sx={{ flexGrow: 1 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.domain}</Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>{r.reason}</Typography>
          </Box>
        </Stack>
      ))}
      <TextField size="small" label="+ Add a competitor" placeholder="rival.com" value={extra} onChange={(e) => setExtra(e.target.value)} />
      <Box sx={{ textAlign: 'right' }}><ActionButton kind="short" variant="contained" size="medium" label="Finish setup" run={finish} /></Box>
    </Stack>
  );
}
StepCompetitors.propTypes = StepKeywords.propTypes;

/**
 * SEO room rebuild (PRD §2) — the setup wizard, resumable from the step the server holds. CVL-500 B: never opened, it
 * opens on the first step whose work is really missing (setup-state.js: the country only when no market is set), and
 * Continue moves to the next missing one, then the
 * Overview. Opened again on purpose ("Set up SEO again": the set-up already done), it starts at ① and Continue walks
 * every step; Back reaches every step.
 */
export default function Wizard({ ws, room, refresh, go, toast }) {
  const progress = setupProgress(room);
  // An owner part-way through it resumes at the step the server holds (CVL-500 A's ③ included); a wizard never
  // opened starts at the first missing step; a set-up already done opens at ① ("Set up SEO again").
  const resume = Number(room?.wizard?.step ?? 0);
  const openAgain = progress.done;
  const openAt = openAgain ? 1 : resume > 0 ? Math.min(resume + 1, 5) : progress.first ?? 1;
  // `again` and the step are the owner's from their first move (Continue or Back): a step saved here may finish the
  // set-up. Until then they follow the room as it lands (CVL-881): the room the wizard opened on can be the cached read
  // from before the last Continue (SeoRoom's read starts again at tick 0 on every mount, as back from Connect Search
  // Console) or an empty one (a failed read), and both said ①.
  // `rev` keys the step on screen, so a re-derived opening also starts its fields from the room that landed (review
  // #2480: ①'s country stayed empty after an empty room).
  const [at, setAt] = React.useState(() => ({ again: openAgain, step: openAt, moved: false, rev: 0 }));
  React.useEffect(() => {
    setAt((s) => (s.moved || (s.again === openAgain && s.step === openAt) ? s : { again: openAgain, step: openAt, moved: false, rev: s.rev + 1 }));
  }, [openAgain, openAt]);
  const { again, step } = at;
  const setStep = (next) => setAt((s) => ({ ...s, step: next, moved: true }));
  const advance = () => {
    refresh();
    const next = nextStep(progress.steps, step, again);
    if (next == null) go('dashboard'); else setStep(next);
  };
  const props = { ws, room, onDone: advance, toast };
  return (
    <Card variant="outlined" sx={{ maxWidth: 640, mx: 'auto', mt: 2, p: 3 }} aria-label="Set up SEO">
      <Stepper step={step} done={progress.steps} />
      {step === 1 ? <StepSite key={at.rev} {...props} /> : null}
      {step === 2 ? <StepConsole key={at.rev} {...props} /> : null}
      {step === 3 ? <StepCrawl key={at.rev} {...props} /> : null}
      {step === 4 ? <StepKeywords key={at.rev} {...props} /> : null}
      {step === 5 ? <StepCompetitors key={at.rev} {...props} /> : null}
      {step > 1 ? <Link component="button" type="button" onClick={() => setStep(step - 1)} sx={{ mt: 2, minHeight: { xs: 44, sm: 36 } }}>Back</Link> : null}
    </Card>
  );
}

Wizard.propTypes = { ws: PropTypes.string.isRequired, room: PropTypes.object, refresh: PropTypes.func, go: PropTypes.func, toast: PropTypes.func };
