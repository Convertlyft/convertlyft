import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { connectCall } from '../../internals/connect-call';
import { RIGHT_LABELS } from '../../internals/team-logic';
import { setLiveAnswer, useLiveJson } from '../../internals/useLiveJson';
import { checkPatterns, matchPreview } from '../../../../../../packages/db/src/recording-paths';
import { CantLoad, GUTTER, RowSkeleton, SettingsRow, SettingsSection } from './SettingsRow';

// SETTINGS → PAGES TO MASK / SKIP IN RECORDINGS (owner ruling Q51). The tag has read
// `mask_paths` and `skip_paths` since CVL-357; this is the first place an owner can set them.
// The pattern rules are the tag's own (packages/db/src/recording-paths.ts): a path starting with
// /, * for any run of characters. The preview runs in the browser against the site's known pages
// as the owner types; the server checks the same rules again on Save.
//
// Lazy-loaded from SettingsGrid, so the dashboard's entry chunk does not carry it.

const LISTS = [
  {
    kind: 'mask_paths',
    id: 'settings-mask-paths',
    label: 'Pages to mask',
    help: 'On these pages the address is recorded as the pattern, like /account/*, and the page title is left out. Visits still count. What is on the page is still recorded. To leave a page out completely, add it to Pages to skip.',
    placeholder: '/account/*\n/orders/*',
  },
  {
    kind: 'skip_paths',
    id: 'settings-skip-paths',
    label: 'Pages to skip',
    help: 'On these pages nothing is recorded or counted at all. A page in both lists is skipped.',
    placeholder: '/admin/*',
  },
];

const toText = (list) => (Array.isArray(list) ? list.join('\n') : '');
const toList = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
const pagesWord = (n) => (n === 1 ? '1 page' : `${n.toLocaleString('en-US')} pages`);

function Preview({ patterns, known }) {
  if (patterns.length === 0) return null;
  const rows = matchPreview(patterns, known, 3);
  return (
    <Stack component="ul" spacing={0.75} sx={{ p: 0, m: 0, mt: 1, listStyle: 'none' }} aria-live="polite">
      {rows.map((r) => (
        <Box component="li" key={r.pattern} sx={{ minWidth: 0 }}>
          <Typography variant="caption" component="p" sx={{ overflowWrap: 'anywhere', lineHeight: 1.5 }}>
            <Box component="code" sx={{ fontFamily: 'monospace', fontWeight: 600 }}>
              {r.pattern}
            </Box>
            <Box component="span" sx={{ color: 'text.secondary' }}>
              {r.count === 0 ? ' matches none of the pages we know yet' : ` matches ${pagesWord(r.count)}`}
            </Box>
          </Typography>
          {r.examples.length ? (
            <Typography variant="caption" component="p" sx={{ color: 'text.secondary', overflowWrap: 'anywhere', lineHeight: 1.5, fontFamily: 'monospace' }}>
              {r.examples.join(', ')}
              {r.count > r.examples.length ? ` and ${(r.count - r.examples.length).toLocaleString('en-US')} more` : ''}
            </Typography>
          ) : null}
        </Box>
      ))}
    </Stack>
  );
}

Preview.propTypes = { known: PropTypes.array.isRequired, patterns: PropTypes.array.isRequired };

function ReadOnlyList({ list }) {
  if (!list.length) {
    return (
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        None set.
      </Typography>
    );
  }
  return (
    <Stack component="ul" spacing={0.25} sx={{ p: 0, m: 0, listStyle: 'none' }}>
      {list.map((p) => (
        <Typography component="li" key={p} variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
          {p}
        </Typography>
      ))}
    </Stack>
  );
}

ReadOnlyList.propTypes = { list: PropTypes.array.isRequired };

export default function RecordingPathsSection({ ws, you, teamState, reload }) {
  const [version, setVersion] = React.useState(0);
  const url = `${CONNECT_BASE}/connect/recording-paths?ws=${ws}`;
  const { data, error } = useLiveJson(url, { reread: `${reload}-${version}` });
  const [drafts, setDrafts] = React.useState({});
  const [saving, setSaving] = React.useState(false);
  const [note, setNote] = React.useState(null); // { ok, text }
  // Another site's unsaved lists and notes never follow a site switch (the room is not remounted).
  React.useEffect(() => { setDrafts({}); setNote(null); }, [ws]);

  const body = (() => {
    if (error && !data) return <CantLoad>Can&apos;t load these lists right now.</CantLoad>;
    if (!data || teamState === 'loading') return null;
    return true;
  })();

  const known = Array.isArray(data?.known) ? data.known : [];
  const mayEdit = data?.may_edit === true;
  const text = (kind) => drafts[kind] ?? toText(data?.[kind]);
  const checks = Object.fromEntries(LISTS.map(({ kind }) => [kind, checkPatterns(toList(text(kind)), kind)]));
  const changed = LISTS.some(({ kind }) => toList(text(kind)).join('\n') !== toText(data?.[kind]));
  const valid = LISTS.every(({ kind }) => checks[kind].ok);

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    setNote(null);
    const lists = { mask_paths: toList(text('mask_paths')), skip_paths: toList(text('skip_paths')) };
    const res = await connectCall('/connect/recording-paths', { method: 'POST', body: { ws, ...lists, confirm: true } });
    setSaving(false);
    if (res.status === 200 && res.body?.status === 'saved') {
      setLiveAnswer(url, (kept) => (kept ? { ...kept, ...lists } : kept));
      setDrafts({});
      setVersion((v) => v + 1);
      setNote({ ok: true, text: res.body.message });
      return;
    }
    const said = res.status === 400 && res.body?.message;
    setNote({ ok: false, text: said || 'These lists were not saved. Try again.' });
  };

  return (
    <SettingsSection
      id="recording-paths"
      title="Pages to mask / skip in recordings"
      caption="Hide the address of private pages, or leave them out completely. One pattern per line: a path starting with /, where * matches anything. Capital letters matter."
    >
      <Box component="form" onSubmit={save} noValidate>
        {LISTS.map((l) => (
          <SettingsRow key={l.kind} id={l.id} label={l.label} help={l.help}>
            {body === true ? (
              mayEdit ? (
                <>
                  <TextField
                    name={l.kind}
                    multiline
                    minRows={2}
                    maxRows={8}
                    fullWidth
                    size="small"
                    placeholder={l.placeholder}
                    value={text(l.kind)}
                    onChange={(e) => {
                      setNote(null);
                      setDrafts((d) => ({ ...d, [l.kind]: e.target.value }));
                    }}
                    error={!checks[l.kind].ok}
                    // The theme draws the border on the root, not the outline, so the error colour goes there.
                    sx={checks[l.kind].ok ? undefined : { '& .MuiOutlinedInput-root': { borderColor: 'error.main' } }}
                    slotProps={{
                      htmlInput: { 'aria-labelledby': l.id, 'aria-describedby': checks[l.kind].ok ? undefined : `${l.id}-err`, spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off', style: { fontFamily: 'monospace' } },
                    }}
                  />
                  {checks[l.kind].ok ? (
                    <Preview patterns={checks[l.kind].patterns} known={known} />
                  ) : (
                    <Typography id={`${l.id}-err`} variant="caption" component="p" role="alert" sx={{ color: 'error.main', mt: 0.75, overflowWrap: 'anywhere' }}>
                      {checks[l.kind].error}
                    </Typography>
                  )}
                </>
              ) : (
                <ReadOnlyList list={Array.isArray(data?.[l.kind]) ? data[l.kind] : []} />
              )
            ) : (
              body ?? <RowSkeleton lines={2} />
            )}
          </SettingsRow>
        ))}
        <Box sx={{ px: GUTTER, py: 1.5, borderTop: '1px solid', borderColor: 'divider', bgcolor: 'background.default' }}>
          {body === true && mayEdit ? (
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { xs: 'stretch', sm: 'center' }, mb: 1 }}>
              <Button
                type="submit"
                variant="outlined"
                size="small"
                disabled={saving || !changed || !valid}
                sx={{ flex: 'none', minHeight: { xs: 44, md: 0 }, alignSelf: { xs: 'stretch', sm: 'center' } }}
              >
                {saving ? 'Saving…' : 'Save'}
              </Button>
              <Typography
                variant="caption"
                component="p"
                role="status"
                sx={{ m: 0, color: note && !note.ok ? 'error.main' : 'text.secondary' }}
              >
                {note
                  ? note.text
                  : known.length
                    ? `Matched against the ${pagesWord(known.length)} we know on this site.`
                    : 'We don’t know any pages on this site yet, so nothing can be matched here.'}
              </Typography>
            </Stack>
          ) : null}
          {body === true && !mayEdit && you ? (
            <Typography variant="caption" component="p" sx={{ m: 0, mb: 1, color: 'text.secondary' }}>
              Only the owner, or someone the owner gave the {RIGHT_LABELS.experiments} right, can change these.
            </Typography>
          ) : null}
          <Typography variant="caption" component="p" sx={{ m: 0, color: 'text.secondary', overflowWrap: 'anywhere' }}>
            These reach your site only if its Convertlyft tag is loaded from your own tag address
            {data?.tag_src ? (
              <>
                {' '}(
                <Box component="code" sx={{ fontFamily: 'monospace' }}>
                  {data.tag_src}
                </Box>
                )
              </>
            ) : null}
            . A tag loaded from the plain /tracker.js address does not read them.
          </Typography>
        </Box>
      </Box>
    </SettingsSection>
  );
}

RecordingPathsSection.propTypes = { reload: PropTypes.number, teamState: PropTypes.string, ws: PropTypes.string, you: PropTypes.object };
