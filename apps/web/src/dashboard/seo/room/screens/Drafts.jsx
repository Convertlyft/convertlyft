import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { CompletedList, ContentCard, Pill, RoomHeader, RoomSkeleton, RoomTable, StateCard } from '../kit';
import { VIEW_TIPS } from '../tips';
import { fmtDate, lengthOk, pathOf } from '../format';
import { roomAction, roomEdit, sayRefusal, useRoomRead } from '../api';
import { ActionButton, DONE_MS, showRefusal } from '../action';
import { showToast } from '../../../internals/undoToasts';
import { DRAFT_FIELD_WORDS, SEO_ACTION as A, SEO_BRIEFS as BW, SEO_DRAFT_EDIT as E } from '../../../../../../../packages/db/src/owner-words';
import { NO_SORT, cursorAt, offsetOf } from './Opportunities';
import { GateCard } from './GateCard';
import { draftHome, draftName } from './draft-name';

// Touch-ups #11: "ready" is a label only ("Ready to publish"); nothing reads it.
const STATUS = { draft: ['Draft', 'neutral'], ready: ['Ready to publish', 'info'], published: ['Published', 'success'] };
const FILL = /(\[Fill in: [^\]]*\])/g;
export const MODEL_LABEL = 'Written by our model — check every line before publishing';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// CVL-482 1.9: a Markdown link [text](url) to an http(s) address only; a "[Fill in: …]" slot is never a link.
const MD_LINK = /\[(?!Fill in:)([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)/gi;
/** Text as HTML: Markdown links to http(s) addresses become <a href>, everything else (javascript:, data:, the link's
 *  own words, the address) is escaped. */
export const linkHtml = (text) => {
  const s = String(text ?? '');
  let out = '';
  let at = 0;
  for (const m of s.matchAll(MD_LINK)) {
    out += `${esc(s.slice(at, m.index))}<a href="${esc(m[2])}">${esc(m[1])}</a>`;
    at = m.index + m[0].length;
  }
  return out + esc(s.slice(at));
};
const paras = (text) => String(text ?? '').split(/\n+/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${linkHtml(p)}</p>`);

/**
 * The draft as HTML an owner can paste: title, meta description, H1, each
 * outline heading with its suggested body text, then the answered FAQ.
 * "[Fill in: …]" slots stay in the text so they cannot be pasted unnoticed.
 */
export function draftHtml(d) {
  const lines = [`<title>${esc(d.title)}</title>`, `<meta name="description" content="${esc(d.meta)}">`, `<h1>${esc(d.h1)}</h1>`];
  const body = d.body ?? [];
  const faq = d.faq ?? [];
  const answered = new Set(faq.map((f) => f.q));
  const used = new Set();
  const section = (heading) => {
    const s = body.find((b) => b.heading === heading && !used.has(b));
    if (s) { used.add(s); lines.push(...paras(s.text)); }
  };
  section(d.h1);
  for (const o of d.outline ?? []) {
    const t = String(o);
    if (t === d.h1) continue;
    if (t.startsWith('FAQ: ')) { if (!answered.has(t.slice(5))) lines.push(`<h3>${esc(t.slice(5))}</h3>`); continue; }
    if (t.startsWith('Use: ')) { lines.push(`<!-- ${esc(t)} -->`); continue; }
    lines.push(`<h2>${esc(t)}</h2>`);
    section(t);
  }
  for (const s of body) if (!used.has(s)) lines.push(`<h2>${esc(s.heading)}</h2>`, ...paras(s.text));
  if (faq.length) {
    lines.push('<h2>Frequently asked questions</h2>');
    for (const f of faq) lines.push(`<h3>${esc(f.q)}</h3>`, ...paras(f.a));
  }
  return lines.join('\n');
}

/** Text with each "[Fill in: …]" slot in amber; the words "Fill in" travel with the colour. */
function Slotted({ text }) {
  return String(text ?? '').split(FILL).map((part, i) => (part.startsWith('[Fill in:') && part.endsWith(']')
    ? <Box component="mark" key={i} sx={{ bgcolor: 'transparent', color: 'warning.main', fontWeight: 600 }}>{part}</Box>
    : <React.Fragment key={i}>{part}</React.Fragment>));
}
Slotted.propTypes = { text: PropTypes.string };

const countFills = (d) => [d.h1, ...(d.body ?? []).map((s) => `${s.heading} ${s.text}`), ...(d.faq ?? []).map((f) => f.a)].reduce((n, t) => n + (String(t ?? '').match(FILL) ?? []).length, 0);
const toForm = (d) => ({ title: d.title, meta: d.meta, h1: d.h1, outline: (d.outline ?? []).join('\n'),
  body: (d.body ?? []).map((s) => ({ heading: s.heading ?? '', text: s.text ?? '' })), faq: (d.faq ?? []).map((f) => ({ q: f.q ?? '', a: f.a ?? '' })) });
const fill = (s, vars) => Object.entries(vars).reduce((t, [k, v]) => t.replace(`{${k}}`, String(v)), s);
/** The form as draft-save takes it: the outline one heading per line, blank lines and end spaces dropped. */
const fromForm = (f) => ({ title: f.title ?? '', meta: f.meta ?? '', h1: f.h1 ?? '', outline: String(f.outline ?? '').split('\n').map((s) => s.trim()).filter(Boolean), body: f.body, faq: f.faq });
/** CVL-482 2.2 review 9: only the fields this editor changed from the draft it loaded, so a Save never puts back
 *  what another save (another tab, the MCP door) wrote meanwhile. */
export function changedFields(d, form) {
  const now = fromForm(form);
  const was = fromForm(toForm(d));
  return Object.fromEntries(Object.keys(now).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(was[k])).map((k) => [k, now[k]]));
}
/** CVL-482 2.2: the fields the owner changed, in the owner's words ("meta description, FAQ"). */
export const keptWords = (kept) => (kept ?? []).map((k) => DRAFT_FIELD_WORDS[k] ?? k).join(', ');
/** Long words (an address, a pasted link) wrap inside their box instead of widening it. */
const WRAP = { overflowWrap: 'anywhere', minWidth: 0 };

function NextStep({ d, onCopy, onPublish }) {
  const where = d.page ? `update ${pathOf(d.page)} in your site's editor` : "paste into a new page in your site's editor";
  return (
    <Card variant="outlined" sx={{ p: 2 }} aria-label="What to do with this">
      <Typography component="h2" sx={{ fontWeight: 600, mb: 1 }}>What to do with this</Typography>
      <Stack component="ol" spacing={0.5} sx={{ m: 0, pl: 2.5, mb: 1.5 }}>
        <Typography component="li" variant="body2">Copy HTML.</Typography>
        <Typography component="li" variant="body2">Fill in the amber parts, then {where}.</Typography>
        <Typography component="li" variant="body2">Mark published, with the page&apos;s address.</Typography>
      </Stack>
      {d.status === 'published' ? (
        <Typography variant="body2" sx={{ mb: 1 }}>Published at {d.publishedUrl ?? 'an address not recorded'}{d.publishedAt ? ` · ${fmtDate(d.publishedAt)}` : ''}{d.publishedVia === 'crawl' ? ' · seen live by the crawl' : ''}</Typography>
      ) : null}
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        {/* CVL-482 1.11 (owner Q8): Short — pressed, "Copying…", then a tick. */}
        <ActionButton kind="short" variant="contained" size="medium" label="Copy HTML" busyLabel={A.copying} doneLabel={A.copied} run={onCopy} sx={{ minHeight: 44 }} />
        <Button variant="outlined" onClick={onPublish} sx={{ minHeight: 44 }}>{d.status === 'published' ? 'Change published address' : 'Mark published'}</Button>
      </Stack>
    </Card>
  );
}
NextStep.propTypes = { d: PropTypes.object.isRequired, onCopy: PropTypes.func.isRequired, onPublish: PropTypes.func.isRequired };

/** CVL-482 2.2: the body and FAQ as fields, saved with the rest of the draft by Save. Long answers wrap (multiline). */
function SuggestedFields({ form, setForm }) {
  const edit = (list, i, key, value) => setForm({ ...form, [list]: form[list].map((x, j) => (j === i ? { ...x, [key]: value } : x)) });
  return (
    <Stack spacing={2} data-draft-fields="">
      {form.body.map((s, i) => (
        <Stack key={`b${i}`} spacing={1}>
          <TextField label={fill(E.sectionHeading, { n: i + 1 })} value={s.heading} onChange={(e) => edit('body', i, 'heading', e.target.value.slice(0, 200))} size="small" fullWidth />
          <TextField label={fill(E.sectionText, { n: i + 1 })} value={s.text} onChange={(e) => edit('body', i, 'text', e.target.value.slice(0, 4000))} multiline minRows={3} fullWidth />
        </Stack>
      ))}
      {form.faq.map((f, i) => (
        <Stack key={`f${i}`} spacing={1}>
          <TextField label={fill(E.question, { n: i + 1 })} value={f.q} onChange={(e) => edit('faq', i, 'q', e.target.value.slice(0, 300))} size="small" fullWidth />
          <TextField label={fill(E.answer, { n: i + 1 })} value={f.a} onChange={(e) => edit('faq', i, 'a', e.target.value.slice(0, 2000))} multiline minRows={2} fullWidth />
        </Stack>
      ))}
    </Stack>
  );
}
SuggestedFields.propTypes = { form: PropTypes.object.isRequired, setForm: PropTypes.func.isRequired };

function Suggested({ d, form, setForm }) {
  const [editing, setEditing] = React.useState(false);
  const fills = countFills({ ...d, body: form.body, faq: form.faq });
  if (!(d.body ?? []).length && !(d.faq ?? []).length) return null;
  return (
    <Card variant="outlined" sx={{ p: 2, ...WRAP }} aria-label="Suggested text">
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography component="h2" sx={{ fontWeight: 600, flexGrow: 1 }}>Body (suggested) and FAQ (answered)</Typography>
        <Button size="small" onClick={() => setEditing(!editing)}>{editing ? E.doneEditing : E.edit}</Button>
      </Stack>
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 1 }}>{MODEL_LABEL}</Typography>
      {fills ? <Typography variant="body2" sx={{ color: 'warning.main', fontWeight: 600, mb: 1 }}>{fills} {fills === 1 ? 'thing' : 'things'} only you can fill in</Typography> : null}
      {editing ? <SuggestedFields form={form} setForm={setForm} /> : null}
      {editing ? null : form.body.map((s, i) => (
        <Box key={`b${i}`} sx={{ mb: 1.5 }}>
          <Typography variant="subtitle2" component="h3" sx={WRAP}>{s.heading}</Typography>
          <Typography variant="body2" sx={{ ...WRAP, whiteSpace: 'pre-line' }}><Slotted text={s.text} /></Typography>
        </Box>
      ))}
      {editing ? null : form.faq.map((f, i) => (
        <Box key={`f${i}`} sx={{ mb: 1.5 }}>
          <Typography variant="subtitle2" component="h3" sx={WRAP}>{f.q}</Typography>
          <Typography variant="body2" sx={{ ...WRAP, whiteSpace: 'pre-line' }}><Slotted text={f.a} /></Typography>
        </Box>
      ))}
    </Card>
  );
}
Suggested.propTypes = { d: PropTypes.object.isRequired, form: PropTypes.object.isRequired, setForm: PropTypes.func.isRequired };

/** CVL-482 2.2: the claim check run again over the owner's saved words — listed with why, never rewritten. It runs
 *  after Save answers (draft-recheck): `state` 'pending' while it runs, 'failed' when it could not run. */
export function RecheckCard({ recheck, state = 'idle' }) {
  if (state === 'pending' || state === 'failed') {
    return (
      <Card role="status" variant="outlined" sx={{ p: 2, ...WRAP }} aria-label={E.checkTitle} aria-busy={state === 'pending'} data-recheck={state}>
        <Typography component="h2" sx={{ fontWeight: 600, mb: 1 }}>{E.checkTitle}</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{state === 'pending' ? E.checking : E.checkFailed}</Typography>
      </Card>
    );
  }
  if (!recheck) return null;
  const lines = recheck.lines ?? [];
  return (
    <Card variant="outlined" sx={{ p: 2, ...WRAP }} aria-label={E.checkTitle} data-recheck={lines.length ? 'lines' : 'clear'}>
      <Typography component="h2" sx={{ fontWeight: 600, mb: 1 }}>{E.checkTitle}</Typography>
      {lines.length ? (
        <>
          <Typography variant="body2" sx={{ mb: 1 }}>{fill(E.checkLines, { n: lines.length, lines: lines.length === 1 ? 'line' : 'lines', them: lines.length === 1 ? 'it' : 'them' })}</Typography>
          <Stack component="ul" spacing={1} sx={{ m: 0, pl: 2.5 }}>
            {lines.map((l) => (
              <Typography component="li" variant="body2" key={`${l.field}:${l.text}`} sx={WRAP}>
                “{l.text}” <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>({DRAFT_FIELD_WORDS[l.field] ?? l.field}): {l.reason}.</Typography>
              </Typography>
            ))}
          </Stack>
        </>
      ) : <Typography variant="body2">✓ {E.checkClear}</Typography>}
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>{fill(E.checkedAt, { when: fmtDate(recheck.at) })}</Typography>
    </Card>
  );
}
RecheckCard.propTypes = { recheck: PropTypes.object, state: PropTypes.oneOf(['idle', 'pending', 'failed']) };

// The claim check's card lives in GateCard.jsx (the brief drawer shows it too); kept exported here for its callers.
export { GateCard };

/** `openBrief` (CVL-482 3.4): a brief's draft opened from Drafts stays here (master's Drafts behaviour) and offers its
 *  brief's Draft tab as a link, "Open in its brief" (draftHome); `tabs` and `backLabel`: the editor as the brief's Draft
 *  tab (BriefBody), under the brief's own Brief | Draft tabs. */
function Editor({ ws, id, back, toast, refresh, openBrief = null, tabs = null, backLabel = 'Drafts' }) {
  const [tick, setTick] = React.useState(0);
  const { data, loading, error } = useRoomRead('drafts', ws, { id }, tick);
  const d = data?.draft;
  const [form, setForm] = React.useState(() => (d ? toForm(d) : null));
  const [confirm, setConfirm] = React.useState(false);
  const [publishing, setPublishing] = React.useState(null);
  const [checkState, setCheckState] = React.useState('idle');
  React.useEffect(() => { if (d) setForm(toForm(d)); }, [d]);
  const home = openBrief ? draftHome(d) : null;
  if (loading && !d) return <RoomSkeleton />;
  if (error || !d || !form) return <StateCard kind="failed" title="This draft did not load" text={error ?? 'It may have been deleted.'} action={<Button color="inherit" onClick={back}>Back to {backLabel}</Button>} />;

  // CVL-482 1.11: resolves false on a refusal (said in the room's banner, with its next step), so a Short button
  // goes back to its label instead of ticking.
  const run = async (action, body, done, what = 'change the draft') => {
    const r = await roomAction(action, ws, { draftId: id, ...body });
    if (!r.ok) return sayRefusal(what, r);
    done?.();
    setTick((t) => t + 1);
    refresh();
    return true;
  };
  // CVL-482 2.2 review 10 (Long): the claim check runs after Save has answered; the card says it is checking until
  // the answer lands, then the draft is read again with the stored check.
  const recheck = async () => {
    setCheckState('pending');
    const r = await roomAction('draft-recheck', ws, { draftId: id });
    setCheckState(r.ok && r.body?.recheck ? 'idle' : 'failed');
    setTick((t) => t + 1);
  };
  // CVL-482 2.2 (Short, with Undo): only the fields this editor changed; the toast's Undo sends back what the save
  // answered as `before` (those fields' old words).
  const save = async () => {
    const changed = changedFields(d, form);
    if (!Object.keys(changed).length) { toast(E.nothingChanged); return false; }
    const r = await roomAction('draft-save', ws, { draftId: id, ...changed });
    if (!r.ok) return sayRefusal('save the draft', r);
    const before = r.body?.before;
    // An action toast stays 10 s (Polaris; ux-research.md §5 rule 5).
    showToast({ message: E.saved, undo: before ? () => run('draft-save', { ...before, undo: true }, () => { toast(E.undone); recheck(); }, 'undo the save') : null, long: true, scope: 'seo' });
    setTick((t) => t + 1);
    refresh();
    recheck();
    return true;
  };
  const copy = () => {
    const withBody = (d.body ?? []).length || (d.faq ?? []).length;
    return (navigator.clipboard?.writeText(draftHtml({ ...d, ...form, outline: form.outline.split('\n') })) ?? Promise.reject(new Error('no clipboard')))
      .then(() => { toast(withBody ? 'Copied — title, meta, headings, body and FAQ.' : 'Copied — title, meta and headings.'); return true; },
        // CVL-482 3.6: a refused clipboard was silent; it is the banner's reason now, with what to do instead.
        () => { showRefusal({ what: 'copy the HTML', reason: BW.copyFailed, next: BW.copyNext }); return false; });
  };
  const counted = (kind, label, key, max) => (
    <TextField label={label} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value.slice(0, max) })} size="small" fullWidth
      helperText={kind ? `${form[key].length} characters${lengthOk(kind, form[key]) ? '' : kind === 'title' ? ' — aim for 30 to 60' : ' — aim for 120 to 160'}` : undefined}
      FormHelperTextProps={kind ? { sx: { color: lengthOk(kind, form[key]) ? 'success.main' : 'warning.main' } } : undefined} />
  );
  return (
    <>
      <RoomHeader back={{ label: backLabel, onClick: back }} title={draftName({ title: d.title, kind: String(d.source ?? '').startsWith('Fix:') ? 'fix' : 'brief', fields: ['meta', 'h1'].filter((f) => d[f]), page: d.page, sourceRef: String(d.source ?? '').replace(/^\w+: /, '') })}
        status={<Pill tone={STATUS[d.status][1]}>{STATUS[d.status][0]}</Pill>}
        meta={`${d.page ? pathOf(d.page) : 'New page'} · ${d.source} · updated ${fmtDate(d.updatedAt)}`}
        actions={(
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            {/* A navigation link (owner Q8: a link, not a press): the brief this draft was sent from, on its Draft tab. */}
            {home ? <Button size="small" variant="text" onClick={() => openBrief(home)} sx={{ minHeight: { xs: 44, sm: 30 } }}>{BW.openInBrief}</Button> : null}
            {/* CVL-482 3.6 (owner Q8): Instant — the label changes at once, a 2-word toast with Undo; a refusal puts it back. */}
            {d.status === 'draft' ? <ActionButton kind="instant" label="Mark ready to publish" run={() => roomEdit(ws, {
              action: 'draft-status', body: { draftId: id, status: 'ready' }, patch: { drafts: (x) => (x?.draft ? { ...x, draft: { ...x.draft, status: 'ready' } } : x) }, message: BW.markedReady, what: 'mark the draft ready',
              back: { action: 'draft-status', body: { draftId: id, status: 'draft' }, patch: { drafts: (x) => (x?.draft ? { ...x, draft: { ...x.draft, status: 'draft' } } : x) }, what: 'undo that' },
            })} /> : null}
            <Button size="small" color="error" onClick={() => setConfirm(true)}>Delete</Button>
            <ActionButton kind="short" variant="contained" label="Save" busyLabel={A.saving} doneLabel={A.saved} run={save} />
          </Stack>
        )}
      />
      {tabs}
      {/* data-draft-grid: the desk's brief pane (CVL-942) keeps one column, its width not the screen's */}
      <Box data-draft-grid="" sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 2fr) minmax(0, 1fr)' }, gap: 2 }}>
        <Stack spacing={2}>
          <Card variant="outlined" sx={{ p: 2 }}>
            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 1.5 }}>{MODEL_LABEL}</Typography>
            {(d.ownerEdited ?? []).length ? <Typography variant="caption" data-owner-edited="" sx={{ display: 'block', mt: -1, mb: 1.5, ...WRAP }}>{fill(E.youChanged, { fields: keptWords(d.ownerEdited) })}</Typography> : null}
            <Stack spacing={2}>
              {counted('title', 'Title', 'title', 120)}
              {counted('meta', 'Meta description', 'meta', 320)}
              {counted(null, 'H1', 'h1', 200)}
              <TextField label="Outline, one heading per line" value={form.outline} onChange={(e) => setForm({ ...form, outline: e.target.value })} multiline minRows={6} fullWidth />
            </Stack>
          </Card>
          <Suggested d={d} form={form} setForm={setForm} />
        </Stack>
        <Stack spacing={2}>
          <NextStep d={d} onCopy={copy} onPublish={() => setPublishing(d.publishedUrl ?? d.page ?? '')} />
          <RecheckCard recheck={d.recheck} state={checkState} />
          <GateCard gate={d.gate} />
          <Card variant="outlined" sx={{ p: 2 }} aria-label="Why">
            <Typography component="h2" sx={{ fontWeight: 600, mb: 1 }}>Why</Typography>
            {(d.why ?? []).length ? (
              <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2 }}>
                {d.why.map((w) => <Typography component="li" variant="body2" key={w}>{w}</Typography>)}
              </Stack>
            ) : <Typography variant="body2" sx={{ color: 'text.secondary' }}>No checklist items are tied to this draft.</Typography>}
          </Card>
        </Stack>
      </Box>
      <Dialog open={publishing !== null} onClose={() => setPublishing(null)} aria-labelledby="draft-published-title">
        <DialogTitle id="draft-published-title">Where did this go live?</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 2 }}>Paste the full address of the published page.</Typography>
          <TextField autoFocus fullWidth size="small" label="Page address" placeholder="https://" value={publishing ?? ''} onChange={(e) => setPublishing(e.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setPublishing(null)}>Cancel</Button>
          <ActionButton kind="short" variant="contained" size="medium" label="Mark published" busyLabel={A.marking} doneLabel={A.marked}
            // The tick shows, then the dialog closes; a refusal closes it at once so the room's banner can be read.
            run={async () => { const ok = await run('draft-published', { url: publishing }, null, 'mark it published'); setTimeout(() => setPublishing(null), ok ? DONE_MS : 0); return ok; }} />
        </DialogActions>
      </Dialog>
      <Dialog open={confirm} onClose={() => setConfirm(false)} aria-labelledby="draft-delete-title">
        <DialogTitle id="draft-delete-title">Delete this draft?</DialogTitle>
        <DialogContent><Typography variant="body2">It cannot be brought back. Nothing on your site changes.</Typography></DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setConfirm(false)}>Keep it</Button>
          {/* Short: Deleting…, then back to the list; a refusal closes the dialog so the banner can be read. */}
          <ActionButton kind="short" color="error" variant="text" size="medium" label="Delete" busyLabel={BW.deleting} doneLabel={BW.draftDeleted}
            run={async () => { const ok = await run('draft-delete', {}, () => toast(BW.draftDeleted), 'delete the draft'); setConfirm(false); if (ok) back(); return ok; }} />
        </DialogActions>
      </Dialog>
    </>
  );
}
Editor.propTypes = { ws: PropTypes.string.isRequired, id: PropTypes.string.isRequired, back: PropTypes.func.isRequired, toast: PropTypes.func.isRequired, refresh: PropTypes.func.isRequired,
  openBrief: PropTypes.func, tabs: PropTypes.node, backLabel: PropTypes.string };
export { Editor as DraftEditor };

/**
 * SEO room rebuild (PRD §10) — drafts made from briefs and fixes, reviewed here
 * before they go anywhere. `kw` in the URL is the open draft's id.
 */
export default function Drafts({ ws, params, tick, refresh, go, setParams, toast }) {
  // CVL-480 D32: `open` pages the work still to do; the server lists what went live apart, as `completed`.
  const { data, loading, error } = useRoomRead('drafts', ws, { cursor: params.cursor, status: 'open' }, tick);
  if (params.kw) return <Editor ws={ws} id={params.kw} back={() => setParams({ kw: undefined })} toast={toast} refresh={refresh} openBrief={(h) => go(h.view, h.params)} />;
  if (loading && !data) return <RoomSkeleton />;
  const rows = data?.rows ?? [];
  const completed = data?.completed ?? [];
  const offset = offsetOf(params.cursor);
  const columns = [
    { key: 'title', label: 'Title', width: '30%', render: (r) => draftName(r), title: (r) => draftName(r) },
    { key: 'page', label: 'Page', width: '22%', phone: true, title: (r) => r.page ?? 'A new page', render: (r) => (r.page ? pathOf(r.page) : 'New page') },
    { key: 'source', label: 'Source', width: '24%', phone: true, render: (r) => r.source },
    { key: 'status', label: 'Status', width: 110, phone: true, render: (r) => <Pill tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Pill> },
    { key: 'updated', label: 'Updated', width: 120, render: (r) => fmtDate(r.updatedAt) },
  ];
  return (
    <>
      <RoomHeader title="Drafts" tip={VIEW_TIPS.drafts} meta={`${data?.badge ?? 0} waiting for review`} />
      {error ? <StateCard kind="failed" title="Drafts did not load" text={error} action={<Button variant="contained" onClick={refresh}>Retry</Button>} /> : null}
      {rows.length === 0 && completed.length > 0 && offset === 0 ? null : rows.length === 0 && !loading && !error ? (
        <StateCard kind="waiting" title="No drafts yet" text={BW.draftsEmpty}
          action={<Button onClick={() => go('opportunities')}>{BW.openBriefs}</Button>} />
      ) : (
        <ContentCard label="Drafts">
          <RoomTable caption="Drafts" sort={NO_SORT} columns={columns} rows={rows} rowKey="id" loading={loading} onRowClick={(r) => setParams({ kw: r.id })}
            footer={{ offset, shown: rows.length, hasPrev: offset > 0, hasNext: Boolean(data?.next), onPrev: () => setParams({ cursor: cursorAt(Math.max(0, offset - 50)) }), onNext: () => setParams({ cursor: data.next }) }} />
        </ContentCard>
      )}
      {completed.length > 0 ? (
        <ContentCard label={BW.completed}>
          <Box sx={{ px: 2, py: 1.5 }}>
            <CompletedList total={data?.completedTotal} items={completed.map((r) => ({
              key: r.id, address: r.publishedUrl ?? r.page, at: r.publishedAt,
              label: <Button size="small" onClick={() => setParams({ kw: r.id })} sx={{ textTransform: 'none', p: 0, minWidth: 0, textAlign: 'left' }}>{draftName(r)}</Button>,
            }))} />
          </Box>
        </ContentCard>
      ) : null}
    </>
  );
}

Drafts.propTypes = {
  ws: PropTypes.string.isRequired, params: PropTypes.object.isRequired, tick: PropTypes.number, refresh: PropTypes.func.isRequired,
  go: PropTypes.func.isRequired, setParams: PropTypes.func.isRequired, toast: PropTypes.func.isRequired,
};
