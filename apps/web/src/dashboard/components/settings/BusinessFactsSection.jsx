import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { BUSINESS_FACTS as W } from '../../../../../../packages/db/src/owner-words';
import { CURRENCIES } from '../../../../business-facts-extract.mjs';
import { useLiveJson } from '../../internals/useLiveJson';
import { liveQueryClient } from '../../internals/liveCache';
import {
  DONE, GROUPS, answerCalls, coverageLine, decidedLines, emptyLine, factValueLine, factsUrl, failureLine, formFrom, formValue, mayAnswer,
  ownLines, pagePath, recommendationLines, safeHref,
} from '../../internals/businessFactsPage';
import { GUTTER, SettingsSection } from './SettingsRow';

// SETTINGS → BUSINESS FACTS (CVL-750 S2 + S3; owner Q98, 3 Nov: "a place with a recommendation, yes / no or edit … think
// grill-me style"). The ONE review page: a card per fact the site states about its business, in its group (To decide,
// Decided, In use), with the value, the verbatim quote, the page it came from and, to decide, our recommendation and
// why, from the stored rule only. S3: Yes / No / Edit on each card to decide, Change on a decided one, Undo after each
// answer, and Add for a price that is not on the site. A seat without the Tasks & recommendations right reads the cards
// with no buttons. Hidden while Business facts is off for the site. Every subject, quote, value, note and reason is
// text the site or the owner wrote: drawn as React text, never as markup.

function PageLink({ url }) {
  const href = safeHref(url);
  const label = pagePath(url);
  return href ? <Link href={href} target="_blank" rel="noopener noreferrer">{label}</Link> : <span>{label}</span>;
}
PageLink.propTypes = { url: PropTypes.string };

const FIELD_SX = { minWidth: 120 };

/** The owner's own price: amount, currency, exact / from / range (and its top), unit and note. */
function PriceForm({ initial, withSubject = false, busy = false, onSave, onCancel }) {
  const [form, setForm] = React.useState(initial);
  const set = (k) => (e) => setForm((v) => ({ ...v, [k]: e.target.value }));
  return (
    <Stack component="form" spacing={1} sx={{ mt: 1 }} onSubmit={(e) => { e.preventDefault(); onSave(form); }}>
      {withSubject ? <TextField size="small" label={W.serviceLabel} value={form.subject ?? ''} onChange={set('subject')} slotProps={{ htmlInput: { maxLength: 300 } }} /> : null}
      <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap sx={{ gap: 1 }}>
        <TextField size="small" label={W.amountLabel} value={form.amount} onChange={set('amount')} slotProps={{ htmlInput: { inputMode: 'decimal' } }} sx={FIELD_SX} />
        <TextField size="small" select label={W.currencyLabel} value={form.currency} onChange={set('currency')} sx={FIELD_SX}>
          {CURRENCIES.map((c) => <MenuItem key={c} value={c}>{c}</MenuItem>)}
        </TextField>
        <TextField size="small" select label={W.basisLabel} value={form.basis} onChange={set('basis')} sx={FIELD_SX}>
          <MenuItem value="exact">{W.basisExact}</MenuItem>
          <MenuItem value="from">{W.basisFrom}</MenuItem>
          <MenuItem value="range">{W.basisRange}</MenuItem>
        </TextField>
        {form.basis === 'range' ? <TextField size="small" label={W.maxLabel} value={form.max} onChange={set('max')} slotProps={{ htmlInput: { inputMode: 'decimal' } }} sx={FIELD_SX} /> : null}
      </Stack>
      <TextField size="small" label={W.unitLabel} value={form.unit} onChange={set('unit')} slotProps={{ htmlInput: { maxLength: 60 } }} />
      <TextField size="small" label={W.noteLabel} value={form.note} onChange={set('note')} slotProps={{ htmlInput: { maxLength: 500 } }} multiline />
      <Stack direction="row" sx={{ gap: 1 }}>
        <Button type="submit" variant="contained" size="small" disabled={busy}>{W.save}</Button>
        <Button type="button" size="small" color="inherit" onClick={onCancel} disabled={busy}>{W.cancel}</Button>
      </Stack>
    </Stack>
  );
}
PriceForm.propTypes = { busy: PropTypes.bool, initial: PropTypes.object.isRequired, onCancel: PropTypes.func.isRequired, onSave: PropTypes.func.isRequired, withSubject: PropTypes.bool };

function FactCard({ f, team, act }) {
  const [open, setOpen] = React.useState(false); // Change on a decided card re-opens Yes / No / Edit
  const rec = f.group === 'decide' ? recommendationLines(f) : null;
  const dec = f.group === 'decided' ? decidedLines(f, team) : null;
  const own = ownLines(f);
  const answering = act && (f.group === 'decide' || (f.group === 'decided' && open));
  const editing = act?.editing === f.id;
  return (
    <Stack component="li" spacing={0.5} data-fact={f.id} sx={{ py: 1.25, '& + li': { borderTop: '1px solid', borderColor: 'divider' } }}>
      <Typography variant="subtitle2" component="p">{f.subject}</Typography>
      {f.not_on_site ? null : <Typography variant="body2" component="p">{own.site || factValueLine(f)}</Typography>}
      {own.own ? <Typography variant="body2" component="p"><strong>{own.own}</strong></Typography> : null}
      {f.override?.note ? <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>{f.override.note}</Typography> : null}
      {f.quote ? (
        <Typography variant="body2" component="blockquote" sx={{ m: 0, pl: 1.5, borderLeft: '3px solid', borderColor: 'divider', color: 'text.secondary' }}>
          {f.quote}
        </Typography>
      ) : null}
      {f.page_url ? (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>
          {W.foundOn.split('{page}')[0]}<PageLink url={f.page_url} />{W.foundOn.split('{page}')[1]}
        </Typography>
      ) : null}
      {rec ? (
        <Box>
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>{W.notUsedYet}</Typography>
          <Typography variant="body2" component="p">
            <span>{W.recommend}</span>{': '}<strong>{rec.label}</strong>
          </Typography>
          {rec.why ? <Typography variant="body2" component="p">{rec.why}</Typography> : null}
        </Box>
      ) : null}
      {dec ? (
        <Box>
          <Typography variant="body2" component="p"><strong>{dec.decision}</strong></Typography>
          {dec.by ? <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>{dec.by}</Typography> : null}
        </Box>
      ) : null}
      {editing ? (
        <PriceForm initial={formFrom(f)} busy={act.busy} onSave={(form) => act.edit(f, form)} onCancel={() => act.setEditing(null)} />
      ) : answering ? (
        <Stack direction="row" sx={{ gap: 1, mt: 0.5 }}>
          {f.recommendation?.yes_offered === false || f.not_on_site ? null : (
            <Button size="small" variant="outlined" disabled={act.busy} onClick={() => act.decide(f, 'yes')}>{W.yes}</Button>
          )}
          <Button size="small" variant="outlined" disabled={act.busy} onClick={() => act.decide(f, 'no')}>{W.no}</Button>
          <Button size="small" variant="outlined" disabled={act.busy} onClick={() => act.setEditing(f.id)}>{W.edit}</Button>
        </Stack>
      ) : act && f.group === 'decided' ? (
        <Box><Button size="small" onClick={() => setOpen(true)}>{W.change}</Button></Box>
      ) : null}
    </Stack>
  );
}
FactCard.propTypes = { act: PropTypes.object, f: PropTypes.object.isRequired, team: PropTypes.object };

/**
 * The section as drawn from the route's answer: pure, so a static render (and axe) can reach it. Nothing while off.
 * `act` (null for a seat without the right) carries the answers: decide(f, yes|no), edit(f, form), add(form),
 * undo(), editing (the card whose form is open), setEditing, adding, setAdding, busy, and note ({ text, undo? }).
 * @param {{ body?: any, team?: any, act?: any }} props
 */
export function BusinessFactsView({ body, team = null, act = null }) {
  if (body?.on !== true) return null;
  const facts = Array.isArray(body.facts) ? body.facts : [];
  const pages = Array.isArray(body.pages) ? body.pages : [];
  return (
    <SettingsSection id="business-facts" title={W.title} caption={W.caption}>
      <Box sx={{ px: GUTTER, pb: 2, pt: 1, borderTop: '1px solid', borderColor: 'divider' }}>
        {act?.note ? (
          <Stack direction="row" role="status" sx={{ gap: 1, alignItems: 'center', mb: 1 }}>
            <Typography variant="body2" component="p">{act.note.text}</Typography>
            {act.note.undo ? <Button size="small" onClick={act.undo} disabled={act.busy}>{W.undo}</Button> : null}
          </Stack>
        ) : null}
        {facts.length === 0 ? <Typography variant="body2" component="p">{emptyLine(body)}</Typography> : (
          <Stack spacing={2}>
            {GROUPS.map(([key, title]) => {
              const inGroup = facts.filter((f) => f.group === key);
              return inGroup.length ? (
                <Box key={key} component="section" aria-label={title}>
                  <Typography variant="overline" component="h3">{title}</Typography>
                  <Stack component="ul" sx={{ p: 0, m: 0, listStyle: 'none' }}>
                    {inGroup.map((f) => <FactCard key={f.id} f={f} team={team} act={act} />)}
                  </Stack>
                </Box>
              ) : null;
            })}
            <Box>
              <Typography variant="body2" component="p" sx={{ color: 'text.secondary' }}>{coverageLine(body)}</Typography>
              {pages.length ? (
                <>
                  <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1 }}>{W.factPages}</Typography>
                  <Stack component="ul" sx={{ pl: 2, m: 0 }}>
                    {pages.map((u) => <Typography key={u} component="li" variant="caption"><PageLink url={u} /></Typography>)}
                  </Stack>
                </>
              ) : null}
              <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1 }}>{W.beyond}</Typography>
            </Box>
          </Stack>
        )}
        {act ? (
          <Box sx={{ mt: 2 }}>
            {act.adding ? (
              <PriceForm withSubject initial={{ subject: '', amount: '', currency: 'AED', basis: 'exact', max: '', unit: '', note: '' }} busy={act.busy}
                onSave={(form) => act.add(form)} onCancel={() => act.setAdding(false)} />
            ) : <Button size="small" variant="outlined" onClick={() => act.setAdding(true)}>{W.addPrice}</Button>}
          </Box>
        ) : <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 2 }}>{W.readOnly}</Typography>}
      </Box>
    </SettingsSection>
  );
}
BusinessFactsView.propTypes = { act: PropTypes.object, body: PropTypes.object, team: PropTypes.object };

// Nothing while it loads or cannot load: the section exists only once the route says it is on for the site.
/** @param {{ ws: string, team?: any }} props */
export default function BusinessFactsSection({ ws, team = null }) {
  const [version, setVersion] = React.useState(0);
  const { data } = useLiveJson(factsUrl(ws), { reread: String(version) });
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState(null); // { text, undo? }
  const [editing, setEditing] = React.useState(null);
  const [adding, setAdding] = React.useState(false);
  const calls = React.useMemo(() => answerCalls(ws), [ws]);
  const run = async (call, done, after) => {
    setBusy(true);
    const res = await call();
    setBusy(false);
    if (res.status !== 200) { setNote({ text: failureLine(res) }); return; }
    setNote({ text: done, undo: res.body?.undo });
    after?.();
    setVersion((v) => v + 1);
    liveQueryClient.invalidateQueries({ predicate: (qq) => String(qq.queryKey?.[2] ?? '').includes('/connect/business-facts') });
  };
  const act = !mayAnswer(team) ? null : {
    busy, note, editing, setEditing, adding, setAdding,
    decide: (f, answer) => run(() => calls.decide(f, answer), f.not_on_site && answer === 'no' ? DONE.removed : DONE[answer]),
    edit: (f, form) => run(() => calls.edit(f, formValue(form), form.note), DONE.edit, () => setEditing(null)),
    add: (form) => run(() => calls.add(String(form.subject ?? '').trim(), formValue(form), form.note), DONE.add, () => setAdding(false)),
    undo: () => (note?.undo ? run(() => calls.undo(note.undo), DONE.undo) : undefined),
  };
  return <BusinessFactsView body={data} team={team} act={act} />;
}
BusinessFactsSection.propTypes = { team: PropTypes.object, ws: PropTypes.string.isRequired };
