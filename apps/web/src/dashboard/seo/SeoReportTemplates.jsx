import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { ActionButton, showRefusal } from './room/action';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormGroup from '@mui/material/FormGroup';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { LiveState } from '../internals/useLiveJson';
import { REPORT_SECTIONS } from '../../../seo-share-report.mjs';
import { siteCaption } from './labels';
import { SECTION_LABELS, sectionsLine } from './report-sections';
import { readTemplates, shareFailureLine, templateAction } from './share-links';

/**
 * REPORT TEMPLATES (SEO wave 3, unit D) — open-seo's Templates, for our report:
 * a name and the sections of a shared report it carries (the score, what the
 * crawl found, the checks it could not run). The owner picks one when making
 * a share link on Reports; the link copies its sections, so editing a template
 * later never changes a link already sent. The owner's only, like the links.
 */

const NAME_MAX = 80;

/** The new-or-edit form. */
export function TemplateForm({ initial, busy, onSave, onCancel }) {
  const [name, setName] = React.useState(initial?.name ?? '');
  const [sections, setSections] = React.useState(initial?.sections ?? [...REPORT_SECTIONS]);
  const toggle = (key) => setSections((now) => (now.includes(key) ? now.filter((k) => k !== key) : [...now, key]));
  return (
    <Box sx={{ mt: 1.5 }}>
      <TextField
        size="small"
        label="Name"
        value={name}
        disabled={busy}
        onChange={(event) => setName(event.target.value)}
        slotProps={{ htmlInput: { maxLength: NAME_MAX } }}
        sx={{ width: { xs: '100%', sm: 360 } }}
      />
      <FormGroup sx={{ mt: 1 }}>
        {REPORT_SECTIONS.map((key) => (
          <FormControlLabel
            key={key}
            control={<Checkbox size="small" checked={sections.includes(key)} disabled={busy} onChange={() => toggle(key)} />}
            label={<Typography variant="body2">{SECTION_LABELS[key]}</Typography>}
          />
        ))}
      </FormGroup>
      <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
        {/* CVL-482 3.6 (owner Q8): Short — Saving…, then a tick; a refusal is the room's banner. */}
        <ActionButton kind="short" variant="contained" size="medium" label="Save template" disabled={busy || name.trim() === '' || sections.length === 0}
          run={() => onSave({ id: initial?.id, name, sections })} />
        <Button color="inherit" disabled={busy} onClick={onCancel}>Cancel</Button>
      </Stack>
    </Box>
  );
}

TemplateForm.propTypes = {
  initial: PropTypes.object,
  busy: PropTypes.bool,
  onSave: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
};

/** The list, for one state of the read. */
export function TemplatesView({ read, editing, busy, line, onNew, onEdit, onDelete, onSave, onCancel }) {
  return (
    <Card variant="outlined">
      <CardContent>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <Typography variant="subtitle1" component="h2">Report templates</Typography>
          {read.state === 'owner' && editing === null ? <Button size="small" onClick={onNew}>New template</Button> : null}
        </Stack>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
          Which parts of a shared report, and of the PDF printed from it, a link carries. Pick a template on Reports
          when you create a share link. A link keeps the parts it was made with, even if the template changes later.
        </Typography>
        {read.state === 'not-owner' ? (
          <Typography variant="body2" sx={{ mt: 1.5 }}>
            Only the owner of this workspace can make report templates, as only the owner can share reports.
          </Typography>
        ) : null}
        {read.state === 'error' ? (
          <Typography variant="body2" sx={{ mt: 1.5 }}>The templates could not be read just now. Nothing was changed.</Typography>
        ) : null}
        {editing === 'new' ? <TemplateForm busy={busy} onSave={onSave} onCancel={onCancel} /> : null}
        {read.state === 'owner' && read.templates.length === 0 && editing === null ? (
          <Typography variant="body2" sx={{ mt: 1.5 }}>
            No templates yet. A link made without one carries the whole report.
          </Typography>
        ) : null}
        <Stack component="ul" spacing={1.5} sx={{ listStyle: 'none', p: 0, m: 0, mt: 1.5 }}>
          {read.templates.map((t) => (
            <Box component="li" key={t.id}>
              {editing === t.id ? (
                <TemplateForm initial={t} busy={busy} onSave={onSave} onCancel={onCancel} />
              ) : (
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
                  <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                    <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{t.name}</Typography>
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {`${sectionsLine(t.sections)}. Updated ${siteCaption(t.updatedAt)}.`}
                    </Typography>
                  </Box>
                  <Button size="small" disabled={busy || editing !== null} onClick={() => onEdit(t.id)}>Edit</Button>
                  <ActionButton kind="short" variant="text" color="error" label="Delete" busyLabel="Deleting…" doneLabel="Deleted" disabled={busy || editing !== null} run={() => onDelete(t.id)} />
                </Stack>
              )}
            </Box>
          ))}
        </Stack>
        {line ? <Alert severity={line.severity} sx={{ mt: 1.5 }}>{line.text}</Alert> : null}
      </CardContent>
    </Card>
  );
}

TemplatesView.propTypes = {
  /** readTemplates()'s answer: { state, templates }. */
  read: PropTypes.object.isRequired,
  /** null, 'new', or the id of the template being edited. */
  editing: PropTypes.string,
  busy: PropTypes.bool,
  line: PropTypes.object,
  onNew: PropTypes.func.isRequired,
  onEdit: PropTypes.func.isRequired,
  onDelete: PropTypes.func.isRequired,
  onSave: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
};

export default function SeoReportTemplates({ ws }) {
  const [read, setRead] = React.useState({ state: 'loading', templates: [] });
  const [editing, setEditing] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [line, setLine] = React.useState(null);
  const reload = React.useCallback(async () => setRead(await readTemplates(ws)), [ws]);
  React.useEffect(() => {
    reload();
  }, [reload]);

  if (read.state === 'loading') return <LiveState error={false} loading what="the report templates" shape="section" />;
  const act = async (body, done) => {
    setBusy(true);
    setLine(null);
    const { status, body: answer } = await templateAction(ws, body);
    setBusy(false);
    if (status !== 200) {
      showRefusal({ what: body.action === 'delete' ? 'delete the template' : 'the template', reason: shareFailureLine(status, answer) });
      return false;
    }
    setEditing(null);
    setLine({ severity: 'success', text: done });
    reload();
    return true;
  };
  return (
    <TemplatesView
      read={read}
      editing={editing}
      busy={busy}
      line={line}
      onNew={() => { setLine(null); setEditing('new'); }}
      onEdit={(id) => { setLine(null); setEditing(id); }}
      onCancel={() => setEditing(null)}
      onSave={(template) => act({ action: 'save', ...template }, 'Saved.')}
      onDelete={(id) => act({ action: 'delete', id }, 'Deleted. Links made with it keep their parts.')}
    />
  );
}

SeoReportTemplates.propTypes = { ws: PropTypes.string.isRequired };
