import * as React from 'react';
import PropTypes from 'prop-types';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Drawer from '@mui/material/Drawer';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Select from '@mui/material/Select';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { SEVERITIES } from '../../internals/severity';
import { useLiveJson } from '../../internals/useLiveJson';
import { CHANGE_KINDS, PAGE_KINDS, REACH_MINUTES, cannotOffer, full, refusalNotes, termsOf } from '../../internals/swaps-logic';
import { autoName, pageWords, plainCannot, plainNote } from '../../internals/swaps-draft';
import { headlineFor, topPages } from '../../internals/swaps-reads';
import SwapRules from './SwapRules';
import { startPick } from '../../internals/swap-picker';
import SwapSuggest from './SwapSuggest';

// THE NEW SWAP PANEL (app audit 2026-09-30, 05-grow/swaps): a side panel at
// desktop width and a full-screen sheet on a phone, so the list stays in view.
// Four questions in order — which page, which part, what it should become, who
// sees it — then a name written from the answers, the policy folded in where a
// refusal can happen, and two ways to save. Nothing here types a CSS selector
// unless "Something else" is chosen.

function Question({ title, id, first, children }) {
  return (
    <Box component="section" sx={{ py: 2.25, borderTop: first ? 0 : 1, borderColor: 'divider' }}>
      <Typography id={id} component="h3" variant="subtitle2" sx={{ fontSize: 14.5, mb: 1 }}>{title}</Typography>
      {children}
    </Box>
  );
}

Question.propTypes = { children: PropTypes.node, first: PropTypes.bool, id: PropTypes.string, title: PropTypes.string.isRequired };

const errOf = (error, field) => (error?.field === field ? error.because : null);

function PagePicker({ ws, draft, onDraft }) {
  const { data } = useLiveJson(`/summary?ws=${ws}`);
  const top = topPages(data);
  if (!top) return <Typography variant="caption" sx={{ display: 'block', mt: 1, color: 'text.secondary' }}>Reading your most-visited pages…</Typography>;
  if (top.pages.length === 0) return null;
  return (
    <Box sx={{ mt: 1.5 }}>
      <Typography variant="caption" sx={{ display: 'block', mb: 0.75, color: 'text.secondary' }}>Your most-visited pages</Typography>
      <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden', bgcolor: 'background.paper' }}>
        {top.pages.map((p, i) => (
          <ListItemButton
            key={p.path}
            selected={draft.page_value === p.path}
            title={p.path}
            onClick={() => onDraft({ ...draft, page_value: p.path })}
            sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 1.5, py: 0.75, borderTop: i ? 1 : 0, borderColor: 'divider' }}
          >
            <Box component="span" sx={{ fontFamily: 'fontFamilyMono', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.path}</Box>
            <Box component="span" sx={{ fontSize: 13, color: 'text.secondary', whiteSpace: 'nowrap' }}>{full(p.visitors)} people</Box>
          </ListItemButton>
        ))}
      </Box>
      <Typography variant="caption" sx={{ display: 'block', mt: 0.75, color: 'text.secondary' }}>{top.caption}</Typography>
    </Box>
  );
}

PagePicker.propTypes = { draft: PropTypes.object.isRequired, onDraft: PropTypes.func.isRequired, ws: PropTypes.string.isRequired };

function Headline({ content, draft }) {
  if (!content) return null;
  const path = draft.page_kind === 'any' ? '/' : draft.page_value.trim();
  const head = draft.page_kind === 'prefix' ? null : headlineFor(content, path);
  const lead = draft.page_kind === 'exact' ? '' : 'It is different on each page. ';
  const said = head ? `On ${pageWords('exact', path)} it reads “${head.h1}” today.` : draft.page_kind === 'exact' ? 'We have not read this page’s headline yet.' : '';
  return (
    <Box sx={{ mt: 1 }}>
      <Typography variant="body2">{`${lead}${said}`.trim()}</Typography>
      {head ? <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>From our crawl of your site on {head.crawled}.</Typography> : null}
    </Box>
  );
}

Headline.propTypes = { content: PropTypes.object, draft: PropTypes.object.isRequired };

export default function SwapBuilder({ ws, state, draft, edit, editOn, onDraft, error, busy, host, siteOk, onSave, onClose }) {
  const [content, setContent] = React.useState(null);
  React.useEffect(() => {
    let live = true;
    connectCall(`/connect/content/pages?ws=${ws}`).then((r) => live && setContent(r.status === 200 ? r.body : null));
    return () => {
      live = false;
    };
  }, [ws]);

  const kind = CHANGE_KINDS.find((c) => c.id === draft.change_kind) ?? CHANGE_KINDS[0];
  const notes = refusalNotes(state);
  const cannot = cannotOffer(state);
  const name = draft.nameTouched ? draft.name : autoName(draft);
  const setKind = (pk) => onDraft({ ...draft, page_kind: pk, page_value: pk === 'any' ? '' : draft.page_value || '/' });

  let caption = null;
  if (edit) caption = editOn && siteOk === true ? `Changes reach visitors within ${REACH_MINUTES} minutes.` : null;
  else if (siteOk === true) caption = `Switching on puts it on ${host} for the people above within ${REACH_MINUTES} minutes.`;
  else if (siteOk === false) caption = `${host} cannot show changes yet (see the top of the page). Switching on changes nothing for visitors until that line is changed.`;

  return (
    <Drawer
      anchor="right"
      open
      onClose={onClose}
      slotProps={{
        paper: {
          role: 'dialog',
          'aria-modal': true,
          'aria-labelledby': 'swap-panel-title',
          sx: { width: { xs: '100%', sm: 560 }, maxWidth: '100%', display: 'flex', flexDirection: 'column', bgcolor: 'background.default' },
        },
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, pl: { xs: 2, sm: 3 }, pr: 1, py: 1, borderBottom: 1, borderColor: 'divider' }}>
        <Typography id="swap-panel-title" component="h2" variant="h6">{edit ? 'Edit swap' : 'New swap'}</Typography>
        <IconButton aria-label="Close without saving" onClick={onClose}><CloseRoundedIcon /></IconButton>
      </Box>

      <Box sx={{ flex: '1 1 auto', overflowY: 'auto', px: { xs: 2, sm: 3 }, pb: 2 }}>
        <Question title="Which page" first>
          <RadioGroup row aria-label="Which page" value={draft.page_kind} onChange={(e) => setKind(e.target.value)} sx={{ columnGap: 2 }}>
            {PAGE_KINDS.map((k) => <FormControlLabel key={k.id} value={k.id} control={<Radio size="small" />} label={k.label} />)}
          </RadioGroup>
          {draft.page_kind === 'any' ? null : (
            <TextField
              size="small"
              fullWidth
              label={draft.page_kind === 'prefix' ? 'Start of the path' : 'Page'}
              value={draft.page_value}
              onChange={(e) => onDraft({ ...draft, page_value: e.target.value })}
              error={Boolean(errOf(error, 'page_value'))}
              helperText={errOf(error, 'page_value')}
              sx={{ mt: 1 }}
            />
          )}
          {draft.page_kind === 'exact' ? <PagePicker ws={ws} draft={draft} onDraft={onDraft} /> : null}
        </Question>

        <Question title="Which part of the page">
          <Select size="small" fullWidth value={draft.part} onChange={(e) => onDraft({ ...draft, part: e.target.value })} SelectDisplayProps={{ 'aria-label': 'Which part of the page' }}>
            <MenuItem value="h1">The main headline</MenuItem>
            <MenuItem value="other">Something else</MenuItem>
          </Select>
          {draft.part === 'h1' ? (
            <Headline content={content} draft={draft} />
          ) : (
            <TextField
              size="small"
              fullWidth
              label="Where it is on the page"
              placeholder="#signup-button"
              value={draft.element_selector}
              onChange={(e) => onDraft({ ...draft, element_selector: e.target.value })}
              error={Boolean(errOf(error, 'element_selector'))}
              helperText={errOf(error, 'element_selector') ?? 'A CSS selector, for example #signup-button. Or pick it on your page below.'}
              sx={{ mt: 1.5 }}
            />
          )}
          {/* G7: point and click on the owner's own page instead of typing a selector. */}
          {state?.site_url ? (
            <Button
              size="small"
              onClick={() => startPick(state.site_url, draft.page_kind === 'any' ? '/' : draft.page_value.trim() || '/', (pick) => onDraft({ ...draft, part: 'other', element_selector: pick.selector, original_text: pick.text }))}
              sx={{ mt: 1 }}
            >
              Pick it on my page
            </Button>
          ) : null}
        </Question>

        <Question title="What should change">
          <Select size="small" fullWidth value={draft.change_kind} onChange={(e) => onDraft({ ...draft, change_kind: e.target.value })} SelectDisplayProps={{ 'aria-label': 'What should change' }}>
            {CHANGE_KINDS.map((c) => <MenuItem key={c.id} value={c.id}>{c.label}</MenuItem>)}
          </Select>
          <TextField
            size="small"
            fullWidth
            multiline
            maxRows={6}
            label={kind.field}
            value={draft.change_value}
            onChange={(e) => onDraft({ ...draft, change_value: e.target.value })}
            error={Boolean(errOf(error, 'change_value'))}
            helperText={errOf(error, 'change_value') ?? kind.help}
            sx={{ mt: 1.5 }}
          />
          {/* G8: suggested wording, for a new swap's words only. */}
          {!edit && draft.change_kind === 'text' ? (
            <SwapSuggest
              ws={ws}
              selector={draft.part === 'h1' ? 'h1' : draft.element_selector}
              original={draft.part === 'h1' ? headlineFor(content, draft.page_kind === 'any' ? '/' : draft.page_value.trim())?.h1 ?? '' : draft.original_text ?? ''}
              pageValue={draft.page_kind === 'any' ? '/' : draft.page_value.trim()}
              onUse={(text) => onDraft({ ...draft, change_value: text, suggested: true })}
            />
          ) : null}
        </Question>

        <Question title="Who sees it">
          <SwapRules ws={ws} draft={draft} terms={termsOf(state)} onDraft={onDraft} error={error} />
        </Question>

        {draft.who === 'some' ? (
          <Question title="Everyone else">
            <Typography variant="body2">Everyone else sees the page as it is.</Typography>
          </Question>
        ) : null}

        <Question title="Name" id="swap-name">
          <TextField
            size="small"
            fullWidth
            multiline
            value={name}
            onChange={(e) => onDraft({ ...draft, name: e.target.value, nameTouched: true })}
            helperText="This is how it shows in your list."
            slotProps={{ htmlInput: { 'aria-labelledby': 'swap-name' } }}
          />
        </Question>

        <Box component="section" sx={{ pt: 2.25, borderTop: 1, borderColor: 'divider', '& .MuiAccordion-root + .MuiAccordion-root': { mt: 1 } }}>
          <Accordion disableGutters variant="outlined">
            <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
              <Typography sx={{ fontWeight: 600, fontSize: 14.5 }}>What we will not swap ({full(notes.length)})</Typography>
            </AccordionSummary>
            <AccordionDetails>
              <Box component="ul" sx={{ m: 0, pl: 2.25, color: 'text.secondary', fontSize: 14, '& li + li': { mt: 0.5 } }}>
                {notes.map((n) => <li key={n}>{plainNote(n)}</li>)}
              </Box>
            </AccordionDetails>
          </Accordion>
          <Accordion disableGutters variant="outlined">
            <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
              <Typography sx={{ fontWeight: 600, fontSize: 14.5 }}>What a rule cannot look at ({full(cannot.length)})</Typography>
            </AccordionSummary>
            <AccordionDetails>
              {cannot.map((c) => {
                const p = plainCannot(c);
                return (
                  <Box key={p.what} sx={{ '& + &': { mt: 1.25 } }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>{p.what}</Typography>
                    <Typography variant="body2" sx={{ color: 'text.secondary' }}>{p.because}</Typography>
                  </Box>
                );
              })}
            </AccordionDetails>
          </Accordion>
        </Box>
      </Box>

      <Box sx={{ px: { xs: 2, sm: 3 }, pt: 1.5, pb: 2, borderTop: 1, borderColor: 'divider', bgcolor: 'background.default' }}>
        {draft.suggested && !edit ? (
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 1 }}>
            Suggested wording is saved switched off. See it on your site with Preview, then switch it on when you are happy with it.
          </Typography>
        ) : null}
        {caption ? (
          <Typography variant="caption" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, color: 'text.secondary' }}>
            {siteOk === false && !edit ? <WarningAmberRoundedIcon sx={{ fontSize: 16, mt: '1px', color: SEVERITIES.warn.ink }} /> : null}
            <span>{caption}</span>
          </Typography>
        ) : null}
        {error && !['page_value', 'element_selector', 'change_value', 'who', 'audience'].includes(error.field) ? (
          <Typography role="alert" variant="body2" sx={{ mt: 1, color: SEVERITIES.warn.ink }}>{error.because}</Typography>
        ) : null}
        <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' }, gap: 1, mt: 1.5, '& .MuiButton-root': { minHeight: { xs: 44, sm: 0 } } }}>
          {edit ? (
            <Button variant="contained" disabled={busy} onClick={() => onSave(undefined)}>{busy ? 'Saving…' : 'Save changes'}</Button>
          ) : (
            <>
              {/* G8: suggested wording goes live only after the owner has seen it on the site. */}
              {draft.suggested ? null : <Button variant="contained" disabled={busy} onClick={() => onSave(true)}>Save and switch on</Button>}
              <Button variant={draft.suggested ? 'contained' : 'outlined'} disabled={busy} onClick={() => onSave(false)}>Save, keep it off</Button>
            </>
          )}
          <Button color="inherit" onClick={onClose}>Cancel</Button>
        </Box>
      </Box>
    </Drawer>
  );
}

SwapBuilder.propTypes = {
  busy: PropTypes.bool,
  draft: PropTypes.object.isRequired,
  edit: PropTypes.bool,
  editOn: PropTypes.bool,
  error: PropTypes.object,
  host: PropTypes.string.isRequired,
  onClose: PropTypes.func.isRequired,
  onDraft: PropTypes.func.isRequired,
  onSave: PropTypes.func.isRequired,
  siteOk: PropTypes.bool,
  state: PropTypes.object,
  ws: PropTypes.string.isRequired,
};
