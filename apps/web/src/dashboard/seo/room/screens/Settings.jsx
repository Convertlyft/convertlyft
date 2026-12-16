import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { RoomHeader } from '../kit';
import { SETTINGS_TIPS, VIEW_TIPS } from '../tips';
import HelpTip from '../HelpTip';
import { fmtDate, fmtNum } from '../format';
import { roomAction, sayRefusal, useRoomRead } from '../api';
import { ActionButton } from '../action';
import CrawlPrice from '../CrawlPrice';
import BuyPages from '../BuyPages';
import SeoContext from '../../SeoContext';
import { CRAWL_DEFAULT, CRAWL_PAGE_STEPS } from '../../../../../seo-crawl-defaults.mjs';
import SeoReportsSection, { SeoWhiteLabelSection } from '../../SeoReportsSection';
import SeoReportTemplates from '../../SeoReportTemplates';
import SeoAgentSetup from '../../SeoAgentSetup';
import MarketsPanel from './markets/MarketsPanel';
import { SEO_FIRST_AUDIT as A, SEO_ROOM as W, SEO_SETUP as T } from '../../../../../../../packages/db/src/owner-words';

export const SECTIONS = [
  ['site', 'Site & market'], ['crawl', 'Crawl'], ['search-console', 'Search Console'],
  ['reports', 'Reports'], ['agent', 'Agent setup'], ['indexing', 'Indexing'],
];
const NOINDEX_PAGE_IDS = ['blocked-by-directive', 'meta-robots-none', 'noindex-page'];
const SCHEDULES = [['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['off', 'Off']]; // CVL-482 3.6 (#13): off, as on Site audit
const fill = (t, vars) => Object.entries(vars).reduce((x, [k, v]) => x.replace(`{${k}}`, String(v)), t);
/** CVL-482 3.6 (#12): the section a deep link names (go('settings', { tab })): a section id, or an old name for one. */
const SECTION_OF = { markets: 'site', devices: 'site', context: 'site', 'white-label': 'reports', templates: 'reports', 'agent-setup': 'agent' };
export const sectionOf = (tab) => (SECTIONS.some(([id]) => id === tab) ? tab : SECTION_OF[tab] ?? null);

/** What the latest crawl can say about indexing, honestly: each part null when the crawl did not record it. */
export function indexingFacts(audit) {
  const latest = audit?.latest?.status === 'done' ? audit.latest : audit?.measured ?? audit?.latest ?? null;
  if (!latest) return null;
  const run = latest.summary?.run ?? {};
  const issues = Array.isArray(latest.summary?.issues) ? latest.summary.issues : [];
  // Only issues that mean "THIS page is noindex" — never `links-to-noindex-urls` (pages that merely link to one).
  const noindex = issues.filter((i) => NOINDEX_PAGE_IDS.includes(i.issueId));
  return {
    crawledAt: latest.finishedAt ?? null,
    robotsBlocked: Array.isArray(run.summary?.robotsBlocked) ? run.summary.robotsBlocked : null,
    usedSitemap: typeof run.config?.useSitemap === 'boolean' ? run.config.useSitemap : null,
    respectsRobots: typeof run.config?.respectRobots === 'boolean' ? run.config.respectRobots : null,
    noindexPages: noindex.length ? noindex.reduce((n, i) => n + (i.pageCount ?? 0), 0) : null,
    noindexUrls: [...new Set(noindex.flatMap((i) => (Array.isArray(i.samples) ? i.samples : [])))],
  };
}

function Section({ id, title, children }) {
  return (
    <Card variant="outlined" id={`seo-settings-${id}`} component="section" aria-labelledby={`seo-settings-${id}-h`} sx={{ p: 2, mb: 2, scrollMarginTop: 80 }}>
      <Stack direction="row" sx={{ alignItems: 'center', mb: 1.5 }}>
        <Typography id={`seo-settings-${id}-h`} component="h2" variant="h6">{title}</Typography>
        {SETTINGS_TIPS[id] ? <HelpTip text={SETTINGS_TIPS[id]} /> : null}
      </Stack>
      {children}
    </Card>
  );
}
Section.propTypes = { id: PropTypes.string.isRequired, title: PropTypes.string.isRequired, children: PropTypes.node };

function SiteAndMarket({ ws, room, toast, refresh, go = null }) {
  const ctx = room.context ?? {};
  const [brand, setBrand] = React.useState(ctx.brandTerms ?? []);
  const [term, setTerm] = React.useState('');
  const [city, setCity] = React.useState(ctx.city ?? '');
  // CVL-482 3.6 (inventory: MISLEADING): no device radio here. It saved a field no check reads; each market carries
  // its own device (MarketsPanel). Save sends the stored one back unchanged.
  const market = (room.markets ?? []).find((m) => m.primary) ?? room.markets?.[0]; // as the wizard reads it
  const device = ctx.device ?? market?.device ?? null;
  const save = async () => {
    const r = await roomAction('wizard-step', ws, { step: 1, payload: { brandTerms: brand, city, ...(device ? { device } : {}) } });
    if (!r.ok) return sayRefusal('save Site & market', r);
    refresh();
    return true;
  };
  const add = () => { const t = term.trim(); if (t && !brand.includes(t)) setBrand([...brand, t]); setTerm(''); };
  return (
    <Stack spacing={2}>
      <Typography variant="body2">Site: <strong>{room.site ?? 'not set — add it in workspace settings'}</strong></Typography>
      <MarketsPanel ws={ws} room={room} toast={toast} refresh={refresh} />
      <TextField size="small" label="City" value={city} onChange={(e) => setCity(e.target.value)} sx={{ maxWidth: 320 }} />
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>{T.deviceOnMarket}</Typography>
      <Box>
        <Typography variant="body2" sx={{ mb: 0.5 }}>{W.brandNames} (kept out of money keywords)</Typography>
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1, mb: 1 }}>
          {brand.map((b) => <Chip key={b} label={b} onDelete={() => setBrand(brand.filter((x) => x !== b))} size="small" />)}
        </Stack>
        <Stack direction="row" spacing={1}>
          <TextField size="small" label="Add a brand term" value={term} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
          <Button onClick={add}>Add</Button>
        </Stack>
      </Box>
      <Box><ActionButton kind="short" variant="contained" size="medium" label="Save" run={save} /></Box>
      {/* CVL-500 B: the room opens on the Overview once the set-up's work is done; the set-up stays one press away. */}
      {go ? (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
          <Button variant="outlined" onClick={() => go('setup')} sx={{ minHeight: { xs: 44, sm: 36 }, alignSelf: 'flex-start' }}>{A.setUpAgain}</Button>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{A.setUpAgainLine}</Typography>
        </Stack>
      ) : null}
      <SeoContext ws={ws} />
    </Stack>
  );
}
SiteAndMarket.propTypes = { ws: PropTypes.string.isRequired, room: PropTypes.object.isRequired, toast: PropTypes.func.isRequired, refresh: PropTypes.func.isRequired, go: PropTypes.func };

function Crawl({ ws, room, refresh }) {
  const ctx = room.context ?? {};
  const [schedule, setSchedule] = React.useState(ctx.crawlSchedule ?? CRAWL_DEFAULT.schedule);
  const [maxPages, setMaxPages] = React.useState(ctx.crawlMaxPages ?? CRAWL_DEFAULT.maxPages);
  const save = async () => {
    const r = await roomAction('set-crawl-schedule', ws, { schedule, maxPages, sources: ctx.crawlSources ?? ['sitemap', 'links'] });
    if (!r.ok) return sayRefusal('save the crawl schedule', r);
    refresh();
    return true;
  };
  // CVL-482 3.6 (#12): the schedule as stored, or that there is none — the form's choices are only a suggestion until Save.
  const stored = ctx.crawlSchedule ? SCHEDULES.find(([k]) => k === ctx.crawlSchedule)?.[1] ?? ctx.crawlSchedule : null;
  return (
    <Stack spacing={2}>
      <Typography variant="body2" data-schedule-row="" sx={{ fontWeight: 600 }}>
        {ctx.crawlSchedule === 'off' ? T.scheduleOff : stored ? fill(T.scheduleNow, { schedule: stored.toLowerCase(), pages: fmtNum(ctx.crawlMaxPages ?? CRAWL_DEFAULT.maxPages) }) : T.scheduleNone}
      </Typography>
      {/* CVL-872 (owner Q-872cap 2): the scheduled crawl never reads past the month's pages, so with none left it waits.
          Owner Q-872up1: where a pack can be bought, how to crawl before the 1st, then Buy more pages. */}
      {stored && ctx.crawlSchedule !== 'off' && room.pagesLeft === 0 ? (
        <Stack spacing={0.5} sx={{ alignItems: 'flex-start' }}>
          <Typography variant="body2" data-schedule-waits="">{T.scheduleNoPages}</Typography>
          {room.pack ? <Typography variant="body2" data-buy-before="">{T.buyBeforeRefill}</Typography> : null}
          <BuyPages ws={ws} pack={room.pack ?? null} refresh={refresh} />
        </Stack>
      ) : null}
      <RadioGroup row value={schedule} onChange={(e) => setSchedule(e.target.value)} aria-label="How often">
        {SCHEDULES.map(([k, l]) => <FormControlLabel key={k} value={k} control={<Radio />} label={l} />)}
      </RadioGroup>
      <TextField select size="small" label="Pages up to" value={maxPages} onChange={(e) => setMaxPages(Number(e.target.value))} sx={{ maxWidth: 200 }}>
        {CRAWL_PAGE_STEPS.map((n) => <MenuItem key={n} value={n} sx={{ '&&': { minHeight: { xs: 44, sm: 36 } } }}>{fmtNum(n)}</MenuItem>)}
      </TextField>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>Sources: {(ctx.crawlSources ?? ['sitemap', 'links']).join(' + ')}</Typography>
      {/* Every scheduled crawl uses the plan's pages: said before the press (Spend, in true words, no price). */}
      <CrawlPrice maxPages={maxPages} pagesLeft={room.pagesLeft ?? null} />
      <Box><ActionButton kind="short" variant="contained" size="medium" label="Save" run={save} /></Box>
    </Stack>
  );
}
Crawl.propTypes = SiteAndMarket.propTypes;

function SearchConsole({ ws, tick }) {
  const { data } = useRoomRead('connections', ws, {}, tick);
  const gsc = (data?.connections ?? []).find((c) => c.provider === 'google_search_console');
  // CVL-482 3.6 (inventory: MISLEADING): a connection Google stopped accepting reads as that, with Reconnect (as Overview says).
  const reauth = gsc?.status === 'needs_reauth';
  return (
    <Stack spacing={1}>
      <Typography variant="body2">
        {gsc?.status === 'connected' ? `Connected · ${gsc.assetLabel ?? gsc.assetRef ?? 'property chosen'} · since ${fmtDate(gsc.connectedAt)}` : reauth ? T.needsReconnect : 'Not connected'}
      </Typography>
      <Box><Button variant="contained" href={`#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`}>{gsc?.status === 'connected' ? 'Manage connection' : reauth ? T.reconnect : 'Connect Search Console'}</Button></Box>
    </Stack>
  );
}
SearchConsole.propTypes = { ws: PropTypes.string.isRequired, tick: PropTypes.number };

function Indexing({ ws, tick, go }) {
  const { data } = useRoomRead('audit', ws, {}, tick);
  const f = indexingFacts(data);
  if (!f) return <Typography variant="body2" sx={{ color: 'text.secondary' }}>We cannot see this yet: the site has not been crawled.</Typography>;
  const unseen = 'We cannot see this yet';
  return (
    <Stack spacing={1}>
      <Typography variant="body2">From the crawl of {fmtDate(f.crawledAt)}.</Typography>
      <Typography variant="body2">robots.txt: {f.respectsRobots == null ? unseen : f.robotsBlocked == null ? 'honoured; the blocked addresses were not recorded' : `honoured; ${fmtNum(f.robotsBlocked.length)} address${f.robotsBlocked.length === 1 ? '' : 'es'} blocked`}</Typography>
      {f.robotsBlocked?.length ? <Box component="ul" sx={{ m: 0, pl: 3, fontSize: 13 }}>{f.robotsBlocked.slice(0, 20).map((u) => <li key={u}>{u}</li>)}</Box> : null}
      <Typography variant="body2">Sitemap: {f.usedSitemap == null ? unseen : f.usedSitemap ? 'read by the crawl' : 'not read by the crawl'}</Typography>
      {f.noindexPages == null ? <Typography variant="body2">Pages told Google not to index them: none flagged by this crawl</Typography> : (
        <Box component="details">
          <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>
            {fmtNum(f.noindexPages)} {f.noindexPages === 1 ? 'page' : 'pages'} told Google not to index {f.noindexPages === 1 ? 'it' : 'them'} · indexed (crawl {fmtDate(f.crawledAt)})
          </Typography>
          {f.noindexUrls.length ? <Box component="ul" sx={{ m: 0, pl: 3, fontSize: 13 }}>{f.noindexUrls.slice(0, 20).map((u) => <li key={u}>{u}</li>)}</Box> : <Typography variant="caption" sx={{ color: 'text.secondary' }}>The crawl did not record which pages.</Typography>}
        </Box>
      )}
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>The robots.txt file itself: {unseen.toLowerCase()} — the crawl does not store it.</Typography>
      {go ? <Typography variant="body2">Your sitemaps as Google reports them, and submitting one: <Link component="button" type="button" onClick={() => go('indexing')} sx={{ verticalAlign: 'baseline' }}>Indexing</Link>.</Typography> : null}
    </Stack>
  );
}
Indexing.propTypes = { ws: PropTypes.string.isRequired, tick: PropTypes.number, go: PropTypes.func };

/** Reports: any seat can read; a non-owner is told plainly who can change it (story 61). */
function Reports({ ws, tick }) {
  const { data } = useRoomRead('shares', ws, {}, tick);
  const owner = data ? data.canManage !== false : true;
  return (
    <Stack spacing={2}>
      {!owner ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>Only the workspace owner can change this.</Typography> : null}
      <SeoReportsSection ws={ws} tick={tick} />
      {/* CVL-482 3.6 (#12): the brand on the printable report, mounted again (share links are off, so the brand only). */}
      <SeoWhiteLabelSection ws={ws} brandOnly />
      <SeoReportTemplates ws={ws} />
    </Stack>
  );
}
Reports.propTypes = { ws: PropTypes.string.isRequired, tick: PropTypes.number };

/** SEO room rebuild (PRD §12) — Settings: one page, anchored list on the left. */
export default function Settings({ ws, room, tick, refresh, toast, go, tab = null }) {
  const jump = (id) => document.getElementById(`seo-settings-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // CVL-482 3.6 (#12): a deep link (Rankings' Configure, the old reports:* links, Country & devices) opens at its section.
  const at = sectionOf(tab);
  React.useEffect(() => {
    if (at) document.getElementById(`seo-settings-${at}`)?.scrollIntoView({ block: 'start' });
  }, [at]);
  return (
    <Box>
      <RoomHeader title="Settings" tip={VIEW_TIPS.settings} meta="Site, market, crawl, Search Console, reports, agent setup and indexing." />
      <Stack sx={{ alignItems: 'flex-start' }} direction={{ xs: 'column', md: 'row' }} spacing={3}>
        <Box component="nav" aria-label="Settings sections" sx={{ position: { md: 'sticky' }, top: 80, minWidth: 180 }}>
          <Stack direction={{ xs: 'row', md: 'column' }} spacing={0.5} sx={{ flexWrap: 'wrap' }}>
            {SECTIONS.map(([id, label]) => <Link key={id} component="button" type="button" underline="hover" onClick={() => jump(id)} sx={{ textAlign: 'left', fontSize: 14, py: 0.5, minHeight: { xs: 44, sm: 36 } }}>{label}</Link>)}
          </Stack>
        </Box>
        <Box sx={{ flexGrow: 1, minWidth: 0, width: '100%' }}>
          <Section id="site" title="Site & market"><SiteAndMarket ws={ws} room={room} toast={toast} refresh={refresh} go={go} /></Section>
          <Section id="crawl" title="Crawl"><Crawl ws={ws} room={room} toast={toast} refresh={refresh} /></Section>
          <Section id="search-console" title="Search Console"><SearchConsole ws={ws} tick={tick} /></Section>
          <Section id="reports" title="Reports"><Reports ws={ws} tick={tick} /></Section>
          <Section id="agent" title="Agent setup"><SeoAgentSetup onNavigate={(page, params) => { window.location.hash = `#/${page}?${new URLSearchParams({ ws, ...params })}`; }} /></Section>
          <Section id="indexing" title="Indexing"><Indexing ws={ws} tick={tick} go={go} /></Section>
        </Box>
      </Stack>
    </Box>
  );
}

Settings.propTypes = { ws: PropTypes.string.isRequired, room: PropTypes.object, tick: PropTypes.number, refresh: PropTypes.func, toast: PropTypes.func, go: PropTypes.func, tab: PropTypes.string };
