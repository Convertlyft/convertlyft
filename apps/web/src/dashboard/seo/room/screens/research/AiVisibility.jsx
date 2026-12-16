import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { ContentCard, Pill, RoomHeader, RoomSkeleton, StatStrip, StateCard } from '../../kit';
import { VIEW_TIPS } from '../../tips';
import { fmtDate, fmtNum } from '../../format';
import { useRoomRead } from '../../api';
import { LocalTable, PressButton, ResearchWaiting, SpendNote, press, refuse, useWaiting } from './shared';
import { SEO_RESEARCH as RW } from '../../../../../../../../packages/db/src/owner-words';
import { AI_LOCATIONS, defaultAiPlace, howItWorks, runAiCheck, shareCaption } from './ai-visibility-view';
import { aiRetryState } from '../../../../../../seo-ai-retry.mjs';
import { KIND_WORDS, mentionKind } from '../../../../../../ai-live-read.mjs';

export const AI_TABS = [{ value: 'mentions', label: 'Mentions' }, { value: 'prompts', label: 'Prompts' }];
export const ASSISTANTS = [
  { value: 'chat_gpt', label: 'ChatGPT' }, { value: 'claude', label: 'Claude' },
  { value: 'gemini', label: 'Gemini' }, { value: 'perplexity', label: 'Perplexity' },
];
const PLATFORM = { chat_gpt: 'ChatGPT', chat_gpt_web: 'GPT-5 mini (web search)', google: 'Google AI', claude: 'Claude', gemini: 'Gemini', perplexity: 'Perplexity' };

/** Strip figures from the stored per-platform counts. */
export function aiFigures(byPlatform) {
  const rows = byPlatform ?? [];
  const total = rows.reduce((s, r) => s + (Number(r.total) || 0), 0);
  const mentioned = rows.reduce((s, r) => s + (Number(r.mentioned) || 0), 0);
  return { total, mentioned, share: total ? Math.round((mentioned / total) * 100) : null, assistants: rows.length };
}

/** AI visibility (PRD §11): the tracked prompt panel, and asking assistants a question of your own. */
export default function AiVisibility({ ws, tab, tick, refresh, setParams, toast }) {
  const blob = useRoomRead('ai', ws, {}, tick);
  const prompts = useRoomRead('prompts', ws, {}, tick);
  const active = tab ?? 'mentions';
  const [question, setQuestion] = React.useState('');
  const [models, setModels] = React.useState(new Set(['chat_gpt', 'perplexity']));
  const [waiting, wrap] = useWaiting();
  const f = aiFigures(blob.data?.byPlatform);
  const pull = blob.data?.latestPull ?? null;
  const answers = (blob.data?.mentions ?? []).length;
  // CVL-446 #16c: the automatic monthly read failed this month: when it tries again (seo-ai-retry.mjs).
  const cooldown = blob.data ? aiRetryState(blob.data.failedReads ?? [], pull?.takenOn ? String(pull.takenOn).slice(0, 10) : null, new Date().toISOString().slice(0, 10)) : null;
  const [picked, setPicked] = React.useState(null);
  const place = picked ?? defaultAiPlace(blob.data?.market);
  const info = howItWorks(place);
  const country = AI_LOCATIONS.find((l) => l.code === place.location);
  // A same-day check for this country and language is refused by the server; say so on the button.
  const sameCheck = pull && pull.locationCode === place.location && pull.languageCode === place.language;

  // CVL-482 3.6: Long presses with their card in place; unreadable / already running / not ready / checked today
  // are the banner's real reason, never "AI visibility checked: no answers named you." (inventory rows 03, prompts 02).
  const check = wrap(RW.waitAi, async () => {
    const r = await runAiCheck(press, ws, place);
    if (!r.ok) return refuse('check AI answers', r);
    toast(r.body?.mentions ? `AI visibility checked: ${r.body.mentions} answers read.` : 'AI visibility checked: no answers named you.');
    refresh();
    return true;
  });
  const ask = wrap(RW.waitAsk, async () => {
    const r = await press('ask-assistants', ws, { prompt: question.trim(), models: [...models], webSearch: true });
    if (!r.ok) return refuse('ask the assistants', r);
    setQuestion('');
    toast('Answers are in.');
    refresh();
    return true;
  });

  const mentionCols = [
    { key: 'question', label: 'Question', width: '50%', render: (r) => r.question, title: (r) => r.question },
    { key: 'platform', label: 'Assistant', phone: true, render: (r) => PLATFORM[r.platform] ?? r.platform },
    // CVL-446 #16d: a link to the site, a name without one, or neither, in this one answer (ai-live-read.mjs mentionKind).
    { key: 'mentioned', label: 'Your site', phone: true, render: (r) => { const k = mentionKind(r, blob.data?.siteUrl ?? ''); return <Pill tone={k === 'cited' ? 'success' : k === 'named' ? 'warning' : 'neutral'}>{KIND_WORDS[k]}</Pill>; } },
    { key: 'aiSearchVolume', label: 'Asked', align: 'right', tip: 'How often the question is asked, by the source’s estimate.', render: (r) => (r.aiSearchVolume == null ? 'no data' : fmtNum(r.aiSearchVolume)) },
  ];

  return (
    <>
      <RoomHeader
        title="AI visibility"
        tip={VIEW_TIPS.ai}
        meta={pull ? `“${pull.query}” · checked ${fmtDate(pull.takenOn)} · ${pull.live ? `your money searches asked live in ${AI_LOCATIONS.find((l) => l.code === pull.locationCode)?.name ?? 'your market'}` : pull.locationCode ? `answers the source holds for ${AI_LOCATIONS.find((l) => l.code === pull.locationCode)?.name ?? 'that country'}` : 'from the source’s tracked question panel'}` : 'Whether AI assistants name this site when people ask.'}
        actions={<PressButton ws={ws} label="Check now" busyLabel="Checking…" disabled={info.platforms.length === 0} refreshedOn={sameCheck ? pull.takenOn : null} run={check} />}
      />
      <Box sx={{ mt: -1, mb: 2 }}><SpendNote ws={ws} /></Box>
      <ResearchWaiting waiting={waiting} />
      {blob.data ? (
        <Stack spacing={1} sx={{ mb: 2 }}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <TextField select size="small" label="Country" value={place.location} sx={{ minWidth: 220 }}
              onChange={(e) => { const l = AI_LOCATIONS.find((x) => x.code === Number(e.target.value)); setPicked(defaultAiPlace({ locationCode: l.code })); }}>
              {AI_LOCATIONS.map((l) => <MenuItem key={l.code} value={l.code}>{l.name}</MenuItem>)}
            </TextField>
            {country && country.languages.length > 1 ? (
              <TextField select size="small" label="Language" value={place.language} sx={{ minWidth: 160 }} onChange={(e) => setPicked({ location: place.location, language: e.target.value })}>
                {country.languages.map((l) => <MenuItem key={l.code} value={l.code}>{l.name}</MenuItem>)}
              </TextField>
            ) : null}
          </Stack>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{info.text}</Typography>
          {info.note ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{info.note}</Typography> : null}
          {cooldown ? <Typography variant="body2" role="status">{cooldown.sentence}</Typography> : null}
        </Stack>
      ) : null}
      {blob.loading && !blob.data ? <RoomSkeleton /> : null}
      {blob.error ? <StateCard kind="failed" title={blob.error} action={<Button variant="contained" size="small" onClick={refresh}>Retry</Button>} /> : null}
      {blob.data ? (
        <StatStrip tiles={[
          { label: 'Mentions', value: pull ? fmtNum(f.mentioned) : '—', caption: pull ? (answers === 0 ? `no answers read on ${fmtDate(pull.takenOn)}` : `in ${fmtNum(f.total)} ${pull.live ? 'answers' : 'tracked answers'}`) : 'Not checked yet — press Check now' },
          { label: 'Share of answers', value: f.share == null ? '—' : `${f.share}%`, caption: shareCaption(pull, answers, f.share) },
          { label: 'Assistants covered', value: pull ? fmtNum(f.assistants) : '—', caption: pull ? (pull.live ? 'asked live' : 'in the tracked panel') : 'Not checked yet' },
        ]} />
      ) : null}
      <ContentCard tabs={AI_TABS} tab={active} onTab={(t) => setParams({ tab: t })} label="AI visibility">
        {active === 'mentions' ? (
          (blob.data?.mentions ?? []).length
            ? <LocalTable caption="AI mentions" columns={mentionCols} rows={blob.data.mentions} rowKey={(r) => `${r.platform}|${r.question}`} />
            : <StateCard kind={pull ? 'nothing' : 'waiting'} title={pull ? (pull.live ? 'No answer named or cited this site' : 'No tracked answers mention this site yet') : 'AI visibility has not been checked yet'} text={pull ? (pull.live ? 'Each is one answer to one of your money searches, not every answer an assistant gives.' : 'The source’s record is a sample of answers, not every answer an assistant gives.') : 'Press Check now.'} action={pull ? <Button size="small" onClick={() => setParams({ tab: 'prompts' })}>Try your own prompts →</Button> : null} />
        ) : (
          <Box sx={{ p: 2 }}>
            <Stack spacing={1.5} component="form" onSubmit={(e) => { e.preventDefault(); if (question.trim() && models.size) void ask(); }}>
              <TextField label="Ask the assistants a question" multiline minRows={2} value={question} onChange={(e) => setQuestion(e.target.value)} slotProps={{ htmlInput: { maxLength: 500 } }} />
              <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
                {ASSISTANTS.map((a) => (
                  <FormControlLabel key={a.value} label={a.label} control={<Checkbox size="small" checked={models.has(a.value)} onChange={(e) => { const n = new Set(models); if (e.target.checked) n.add(a.value); else n.delete(a.value); setModels(n); }} />} />
                ))}
              </Stack>
              <Box><PressButton ws={ws} label="Ask" busyLabel="Asking…" variant="contained" disabled={!question.trim() || models.size === 0} run={ask} /><SpendNote ws={ws} /></Box>
            </Stack>
            {(prompts.data?.runs ?? []).length === 0 ? (
              <StateCard kind="waiting" title="No questions asked yet" text="Ask a question your customers would ask; each assistant’s answer appears side by side." />
            ) : (prompts.data.runs.map((run) => (
              <Box key={run.runId} sx={{ mt: 2 }}>
                <Typography sx={{ fontWeight: 600 }}>{run.prompt}</Typography>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>Asked {fmtDate(run.takenOn)}{run.lookFor ? ` · looking for ${run.lookFor}` : ''}</Typography>
                <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(auto-fit, minmax(260px, 1fr))' }, gap: 1.5, mt: 1 }}>
                  {(run.answers ?? []).map((a) => (
                    <Card key={`${run.runId}|${a.model}`} variant="outlined" sx={{ p: 1.5 }}>
                      <Stack sx={{ alignItems: 'center' }} direction="row" spacing={1}>
                        <Typography sx={{ fontWeight: 600, fontSize: 14, flexGrow: 1 }}>{a.modelName ?? a.model}</Typography>
                        {a.status && a.status !== 'answered' ? <Pill tone="warning">No answer</Pill> : <Pill tone={a.mentioned ? 'success' : 'neutral'}>{a.mentioned ? 'Names you' : 'Does not name you'}</Pill>}
                      </Stack>
                      <Typography variant="body2" sx={{ mt: 1, whiteSpace: 'pre-wrap' }}>{String(a.answer ?? '').slice(0, 900) || '—'}</Typography>
                    </Card>
                  ))}
                </Box>
              </Box>
            )))}
          </Box>
        )}
      </ContentCard>
    </>
  );
}
AiVisibility.propTypes = {
  ws: PropTypes.string.isRequired, tab: PropTypes.string, tick: PropTypes.number,
  refresh: PropTypes.func, setParams: PropTypes.func, toast: PropTypes.func,
};
