import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import MenuItem from '@mui/material/MenuItem';
import { ContentCard, Pill, RoomHeader, RoomSkeleton, StatStrip, StateCard } from '../kit';
import { VIEW_TIPS } from '../tips';
import { INTENT_WORDS, difficultyTone, fmtDate, fmtVol } from '../format';
import { roomAction, sayRefusal, useRoomRead } from '../api';
import { useBriefAdds } from '../briefAdds';
import { DEFAULT_LOCATION_CODE, getLanguageCode, getLocationLabel } from '../../locations';
import { SEO_ACTION as A, SEO_RESEARCH as RW } from '../../../../../../../packages/db/src/owner-words';
import { CountrySelect, LocalTable, PressButton, ResearchWaiting, SpendNote, press, refuse, useWaiting } from './research/shared';
import { MODE_FOR_TAB, RESEARCH_TABS, researchRows, seedRow as seedRowOf, tabPull } from './research/researchTabs';
import DomainOverview from './research/DomainOverview';
import Backlinks from './research/Backlinks';
import AiVisibility from './research/AiVisibility';

/**
 * SEO room rebuild (PRD §11) — Research: free-form lookups beyond this site.
 * One screen component, four views. Every lookup is paid and runs only when the
 * owner presses it; research is included in the plan, so no price is said, only
 * that it uses today's limit for paid search data (CVL-482 3.6, research/shared.jsx).
 * A press that did not happen says the server's reason in the room's banner.
 */
export default function Research(props) {
  const { view } = props;
  if (view === 'domain') return <DomainOverview {...props} />;
  if (view === 'backlinks') return <Backlinks {...props} />;
  if (view === 'ai') return <AiVisibility {...props} />;
  return <KeywordResearch {...props} />;
}
Research.propTypes = { view: PropTypes.string };

export { RESEARCH_TABS, researchRows };

const fill = (t, vars) => Object.entries(vars).reduce((x, [k, v]) => x.replace(`{${k}}`, String(v)), t);

function KeywordResearch({ ws, tab, room, tick, refresh, setParams, toast }) {
  const read = useRoomRead('keywords', ws, {}, tick);
  const latest = read.data?.latest ?? null;
  const primary = room?.markets?.find((m) => m.primary) ?? room?.markets?.[0];
  const [seed, setSeed] = React.useState('');
  const [country, setCountry] = React.useState(Number(primary?.locationCode) || DEFAULT_LOCATION_CODE);
  const [selected, setSelected] = React.useState(new Set());
  const active = tab ?? 'ideas';
  const [intent, setIntent] = React.useState('');
  const [waiting, wrap] = useWaiting();

  // CVL-482 3.6: a refusal (the cap, "already fetched today", nothing came back) is the banner's real reason, so the
  // old failed card and its Retry (a no-op after Fetch related, inventory #14) are gone.
  const search = () => {
    const keyword = seed.trim();
    if (!keyword) return false;
    return wrap(fill(RW.waitSearch, { q: keyword }), async () => {
      const r = await press('research-keywords', ws, { seed: keyword, mode: MODE_FOR_TAB[active], location_code: country, language_code: getLanguageCode(country) });
      if (!r.ok) return refuse(`search “${keyword}”`, r);
      toast(`Results for “${keyword}” are in.`);
      refresh();
      return true;
    })();
  };

  const pull = tabPull(read.data, active);
  const rows = researchRows(pull, active, intent);
  const seedRow = seedRowOf(read.data);
  const tabLabel = RESEARCH_TABS.find((t) => t.value === active)?.label ?? 'Ideas';
  const fetchTab = () => wrap(fill(RW.waitFetch, { tab: tabLabel.toLowerCase(), q: latest.seed }), async () => {
    const r = await press('research-keywords', ws, { seed: latest.seed, mode: MODE_FOR_TAB[active], location_code: latest.locationCode, language_code: latest.languageCode ?? getLanguageCode(latest.locationCode) });
    if (!r.ok) return refuse(`fetch ${tabLabel.toLowerCase()} for “${latest.seed}”`, r);
    toast(`${tabLabel} for “${latest.seed}” are in.`);
    refresh();
    return true;
  })();
  // Tracking is in the site's market (track-keywords sends none: the primary), not the country searched; the button
  // says which. Undo takes back only the searches this press added, never one tracked before (inventory row 13).
  const marketName = primary ? primary.name ?? getLocationLabel(Number(primary.locationCode)) : null;
  const track = async (keywords) => {
    const r = await roomAction('track-keywords', ws, { keywords });
    if (!r.ok) return sayRefusal(`track ${keywords.length === 1 ? `“${keywords[0]}”` : `${keywords.length} searches`}`, r);
    setSelected(new Set());
    const added = r.body?.added ?? r.body?.check?.keywords ?? [];
    if (!added.length) return toast(RW.alreadyTracked);
    return toast(added.length === 1 ? A.searchTracked : A.searchesTracked, () => roomAction('untrack-keywords', ws, { keywords: added }));
  };
  // CVL-532: each add starts its brief too (briefAdds.jsx): several ask first, the button shows its progress, and every
  // refusal is said.
  const adds = useBriefAdds(ws, { toast, onDone: () => setSelected(new Set()) });
  const addOpp = (keywords) => adds.run(keywords);
  // Export: the list as it is shown (this tab, this intent), as a CSV file. Nothing is bought.
  const exportList = () => {
    const cell = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const csv = ['keyword,volume,kd,intent', ...rows.map((r) => [r.keyword, r.volume, r.kd, r.intent].map(cell).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`${csv}\n`], { type: 'text/csv' }));
    a.download = `keyword-research-${String(latest.seed).replace(/[^a-z0-9]+/gi, '-')}-${active}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  const picked = [...selected];

  const columns = [
    { key: 'keyword', label: 'Keyword', width: '40%', render: (r) => r.keyword, title: (r) => r.keyword },
    { key: 'volume', label: 'Volume', align: 'right', phone: true, tip: 'Estimated monthly searches in this country, as the source models them. "no data" means the source has no figure.', render: (r) => fmtVol(r.volume) },
    { key: 'kd', label: 'KD', align: 'right', phone: true, tip: 'How hard the top results are to outrank, 0 to 100 (estimated).', render: (r) => (r.kd == null ? '—' : <Pill tone={difficultyTone(r.kd)}>{Math.round(r.kd)}</Pill>) },
    { key: 'intent', label: 'Intent', phone: true, tip: 'What the person searching most likely wants (estimated).', render: (r) => (r.intent ? <Pill>{INTENT_WORDS[r.intent] ?? r.intent}</Pill> : '—') },
  ];
  const trackLabel = marketName ? fill(RW.trackIn, { market: marketName }) : 'Track';

  return (
    <>
      <RoomHeader title="Keyword research" tip={VIEW_TIPS.research} meta={latest ? `Last search “${latest.seed}” · ${getLocationLabel(latest.locationCode) ?? latest.locationCode} · ${fmtDate(latest.takenOn)}` : 'Look up any search, in any country.'} />
      {adds.dialog}
      <Card variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} component="form" onSubmit={(e) => { e.preventDefault(); search(); }}>
          <TextField size="small" label="Keyword" value={seed} onChange={(e) => setSeed(e.target.value)} sx={{ flexGrow: 1 }} slotProps={{ htmlInput: { maxLength: 120 } }} />
          <CountrySelect value={country} onChange={setCountry} />
          <PressButton ws={ws} label="Search" busyLabel="Searching…" variant="contained" disabled={!seed.trim()} run={search} />
        </Stack>
        <Box sx={{ mt: 1 }}><SpendNote ws={ws} /></Box>
      </Card>
      <ResearchWaiting waiting={waiting} />
      {read.loading && !read.data ? <RoomSkeleton /> : null}
      {read.error ? <StateCard kind="failed" title={read.error} action={<Button variant="contained" size="small" onClick={refresh}>Retry</Button>} /> : null}
      {!read.loading && !latest ? <StateCard kind="waiting" title="Enter a keyword to get started" text="Search any phrase to see its volume, difficulty, intent and the searches around it." /> : null}
      {latest ? (
        <>
          <StatStrip tiles={[
            // A seed missing from the rows is not "no data": the source was never asked about the phrase on its own.
            { label: 'Volume', value: seedRow?.volume == null ? '—' : fmtVol(seedRow.volume), caption: !seedRow ? RW.seedMissing : seedRow.volume == null ? 'no volume data from the source' : `“${latest.seed}”, estimated monthly searches` },
            { label: 'Difficulty', value: seedRow?.kd == null ? '—' : Math.round(seedRow.kd), caption: 'estimated, 0–100' },
            { label: 'Intent', value: seedRow?.intent ? INTENT_WORDS[seedRow.intent] ?? seedRow.intent : '—', caption: 'estimated' },
            { label: 'Results', value: pull ? rows.length : '—', caption: pull ? `${tabLabel.toLowerCase()}, taken ${fmtDate(pull.takenOn)}` : `${tabLabel.toLowerCase()} not fetched` },
          ]} />
          <ContentCard
            tabs={RESEARCH_TABS} tab={active} onTab={(t) => { setSelected(new Set()); setParams({ tab: t }); }} label="Keyword research results"
            toolbar={pull ? (
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <TextField select size="small" label="Intent" value={intent} onChange={(e) => { setSelected(new Set()); setIntent(e.target.value); }} sx={{ minWidth: 130 }}>
                  <MenuItem value="">All</MenuItem>
                  {Object.entries(INTENT_WORDS).map(([k, v]) => <MenuItem key={k} value={k}>{v}</MenuItem>)}
                </TextField>
                <Button size="small" variant="outlined" onClick={exportList} disabled={!rows.length}>{RW.exportList}</Button>
              </Stack>
            ) : null}
          >
            {!pull ? (
              <StateCard kind="waiting" title={`${tabLabel} not fetched for '${latest.seed}' yet.`} text={active === 'questions' ? RW.questionsNote : undefined}
                action={<Stack spacing={0.5} sx={{ alignItems: 'flex-start' }}><PressButton ws={ws} label={`Fetch ${tabLabel.toLowerCase()}`} busyLabel="Fetching…" run={fetchTab} /><SpendNote ws={ws} /></Stack>} />
            ) : rows.length === 0 && intent ? (
              <StateCard kind="nothing" title={`No ${INTENT_WORDS[intent].toLowerCase()} keywords in this list.`} action={<Button color="inherit" size="small" onClick={() => setIntent('')}>Clear filter</Button>} />
            ) : rows.length === 0 ? (
              <StateCard kind="nothing" title={active === 'questions' ? 'No questions in this result' : 'Nothing came back for this search'} text={active === 'questions' ? 'The phrase matches for this search held no question-shaped searches.' : 'Try a broader phrase or another country.'} />
            ) : (
              <LocalTable
                caption="Keyword research results" columns={columns} rows={rows} rowKey="keyword"
                selected={selected} onSelect={setSelected}
                bulk={<><Button size="small" onClick={() => track(picked)}>{trackLabel}</Button><Button size="small" disabled={adds.busy} onClick={() => addOpp(picked)}>{adds.label ?? RW.addToBriefs}</Button></>}
                // A phone card has no checkbox: each card's own "⋯" tracks it or adds it.
                rowMenu={(r) => [{ label: trackLabel, onClick: () => track([r.keyword]) }, { label: adds.label ?? RW.addToBriefs, disabled: adds.busy, onClick: () => addOpp([r.keyword]) }]}
              />
            )}
          </ContentCard>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>Volumes are the source’s estimated monthly searches; difficulty and intent are estimated.</Typography>
        </>
      ) : null}
    </>
  );
}
KeywordResearch.propTypes = {
  ws: PropTypes.string.isRequired, tab: PropTypes.string, room: PropTypes.object, tick: PropTypes.number,
  refresh: PropTypes.func, setParams: PropTypes.func, toast: PropTypes.func,
};
