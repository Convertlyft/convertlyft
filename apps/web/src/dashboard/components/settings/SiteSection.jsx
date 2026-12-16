import CaptureSetting from './CaptureSetting';
import { CAPTURE } from '../../../../../../packages/db/src/owner-words';
import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { canEditSiteAddress, saveSiteAddress } from '../../internals/site-address';
import { TAG_LIMIT, recordingLine } from '../../internals/settingsPage';
import { reportZone, zoneWords } from '../../internals/reportZone';
import { canEditReportZone, saveReportZone, savedLine, zoneChoices } from '../../internals/reportZoneSetting';
import { setLiveAnswer, useLiveJson } from '../../internals/useLiveJson';
import { CantLoad, GUTTER, RowSkeleton, SettingsRow, SettingsSection } from './SettingsRow';
import { SITE_TYPE_HELP, SITE_TYPE_LABEL } from '../../internals/siteTypeCopy';
import { WHAT_COUNTS } from '../../../../../../packages/db/src/owner-words';
import WhatCountsSetting from './WhatCountsSetting';

// Its own chunk: your site's type (Page types PT27), shared with the Page types room.
const SiteTypeSetting = React.lazy(() => import('../page-types/SiteTypeLine').then((m) => ({ default: m.SiteTypeSetting })));

// SETTINGS → THIS SITE (redesign, app audit 2026-09-30): what Convertlyft looks
// at on the site, and what it records from visits.
//
// THE ADDRESS keeps its one save path (internals/site-address.js, shared with
// the setup wizard): Save stays grey until the value changes, the server's
// refusal sentences, and "Saved. We now read …". A seat the server would refuse
// is shown the address as text. A read that failed says so — a blank field
// would read as "no address saved".
//
// THE RECORDING SWITCHES are read-only (there is no write path), plain text,
// never a green chip: a setting is not a win. Beside replay and heatmap, from the
// stored recordings and clicks, whether anything is actually being recorded and
// when (owner, 2026-10-05) — a switch that is on says nothing about the tag,
// which has to allow it too.

const RECORDING = [
  {
    kind: 'replay',
    label: 'Recordings of visits',
    help: 'Records how each page looked and where people went and clicked. What they typed is never recorded, and email addresses, card numbers and phone numbers on the page are hidden. Works with the tag your site already has.',
  },
  {
    kind: 'heatmap',
    label: 'Click heatmap',
    help: 'Records where people click or tap, drawn over a picture of the page. Works only when the tag on your site allows it too.',
  },
];

function Address({ ws, you, teamState, reload }) {
  const [version, setVersion] = React.useState(0);
  const tagUrl = `${CONNECT_BASE}/connect/install/tag?ws=${ws}`;
  const tag = useLiveJson(tagUrl, { reread: `${reload}-${version}` });
  const [draft, setDraft] = React.useState(null);
  const [saving, setSaving] = React.useState(false);
  const [note, setNote] = React.useState(null); // { ok, text }
  React.useEffect(() => { setDraft(null); setNote(null); }, [ws]);

  if (tag.error && !tag.data) return <CantLoad>Can&apos;t load the saved address right now.</CantLoad>;
  if (!tag.data || teamState === 'loading') return <RowSkeleton lines={1} />;

  const saved = tag.data.site_url ?? '';
  const value = draft ?? saved;
  if (!canEditSiteAddress(you)) {
    return (
      <>
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
          {saved || 'No address saved yet.'}
        </Typography>
        {you ? (
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
            Only the owner, or someone the owner gave the Data connections right, can change the site address.
          </Typography>
        ) : null}
      </>
    );
  }

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    setNote(null);
    const result = await saveSiteAddress(ws, value);
    setSaving(false);
    if (!result.ok) {
      setNote({ ok: false, text: result.message });
      return;
    }
    setLiveAnswer(tagUrl, (kept) => (kept ? { ...kept, site_url: result.siteUrl ?? null } : kept));
    setDraft(null);
    setVersion((v) => v + 1);
    setNote({
      ok: true,
      text: result.siteUrl
        ? `Saved. We now read ${result.siteUrl} when we look at your site.`
        : 'Saved. This workspace has no site address now, so we cannot look at the site until you add one.',
    });
  };

  return (
    <Box component="form" onSubmit={save}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
        <TextField
          name="site_url"
          placeholder="https://example.com"
          size="small"
          value={value}
          onChange={(e) => setDraft(e.target.value)}
          error={note?.ok === false}
          slotProps={{ htmlInput: { 'aria-label': 'Site address', spellCheck: false } }}
          sx={{ flex: '1 1 auto', minWidth: 0 }}
        />
        <Button type="submit" variant="outlined" size="small" disabled={saving || value === saved} sx={{ flex: 'none', minHeight: { xs: 44, md: 40 } }}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </Stack>
      {note ? (
        <Typography variant="caption" component="p" role="status" sx={{ mt: 0.75, color: note.ok ? 'text.secondary' : 'error.main' }}>
          {note.text}
        </Typography>
      ) : null}
    </Box>
  );
}

Address.propTypes = { reload: PropTypes.number, teamState: PropTypes.string, ws: PropTypes.string, you: PropTypes.object };

// K3: the zone this site's report days are counted in. The Owner or an admin picks it from the zones the
// browser knows, by place name (a native list: ~400 entries, typed to jump); everyone else reads it. The
// browser's own zone is offered as a hint that only fills the list: nothing changes without Save.
export function ReportZone({ ws, you, teamState }) {
  // CVL-733: the roster's zone, read on every render. A row that mounted before the roster landed (a slow cold reload)
  // [removed when published: a note that named a real site or a private business detail]
  const [savedHere, setSaved] = React.useState(null);
  const saved = savedHere ?? reportZone();
  const [draft, setDraft] = React.useState(null);
  const [saving, setSaving] = React.useState(false);
  const [note, setNote] = React.useState(null); // { ok, text }
  React.useEffect(() => { setSaved(null); setDraft(null); setNote(null); }, [ws]);
  const choices = React.useMemo(() => zoneChoices(saved), [saved]);
  if (teamState === 'loading') return <RowSkeleton lines={1} />;
  const value = draft ?? saved;
  if (!canEditReportZone(you)) {
    return (
      <>
        <Typography variant="body2">{zoneWords(saved)}</Typography>
        {you ? (
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
            Only the owner or an admin can change the report time zone.
          </Typography>
        ) : null}
      </>
    );
  }
  let browser = null;
  try {
    browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    browser = null;
  }
  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    setNote(null);
    const result = await saveReportZone(ws, value);
    setSaving(false);
    if (!result.ok) {
      setNote({ ok: false, text: result.message });
      return;
    }
    setSaved(result.zone);
    setDraft(null);
    setNote({ ok: true, text: savedLine(result.zone) });
  };
  return (
    <Box component="form" onSubmit={save}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
        <TextField
          select
          name="report_timezone"
          size="small"
          value={value}
          onChange={(e) => setDraft(e.target.value)}
          error={note?.ok === false}
          slotProps={{ select: { native: true }, htmlInput: { 'aria-label': 'Report time zone' } }}
          sx={{ flex: '1 1 auto', minWidth: 0, '& select': { fontFamily: (t) => t.typography.fontFamily, minHeight: { xs: 27, md: 23 } } }}
        >
          {choices.map((z) => (
            <option key={z.value} value={z.value}>
              {z.label}
            </option>
          ))}
        </TextField>
        <Button type="submit" variant="outlined" size="small" disabled={saving || value === saved} sx={{ flex: 'none', minHeight: { xs: 44, md: 40 } }}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </Stack>
      {note ? (
        <Typography variant="caption" component="p" role="status" sx={{ mt: 0.75, color: note.ok ? 'text.secondary' : 'error.main' }}>
          {note.text}
        </Typography>
      ) : browser && browser !== value ? (
        <Typography variant="caption" component="p" sx={{ mt: 0.75, color: 'text.secondary' }}>
          This browser is on {zoneWords(browser)}.{' '}
          <Button size="small" variant="text" onClick={() => setDraft(browser)} sx={{ px: 0, py: 0.5, minWidth: 0, verticalAlign: 'baseline', fontSize: 'inherit' }}>
            Use {zoneWords(browser)}
          </Button>
        </Typography>
      ) : null}
    </Box>
  );
}

ReportZone.propTypes = { teamState: PropTypes.string, ws: PropTypes.string, you: PropTypes.object };

function Switch({ flags, kind }) {
  if (flags.error && !flags.data) return <CantLoad />;
  if (!flags.data) return <RowSkeleton lines={2} />;
  const r = recordingLine(flags.data, kind);
  return (
    <>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {r.value}
      </Typography>
      {r.line ? (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.25, lineHeight: 1.5 }}>
          {r.line}
          {r.needsTag ? ` ${TAG_LIMIT}` : ''}
        </Typography>
      ) : null}
    </>
  );
}

Switch.propTypes = { flags: PropTypes.object.isRequired, kind: PropTypes.string.isRequired };

export default function SiteSection({ ws, wsName, you, teamState, flags, reload }) {
  return (
    <SettingsSection id="site" title="This site" caption={`What Convertlyft looks at on ${wsName}, and what it records from visits.`}>
      <SettingsRow
        id="settings-address"
        label="Site address"
        help="The address people visit. We read its homepage to check the tag and see what the site is built with. We only read the address saved here."
      >
        <Address ws={ws} you={you} teamState={teamState} reload={reload} />
      </SettingsRow>
      <SettingsRow id="settings-site-type" label={SITE_TYPE_LABEL} help={SITE_TYPE_HELP}>
        <React.Suspense fallback={<RowSkeleton lines={1} />}>
          <SiteTypeSetting ws={ws} team={you ? { you } : null} />
        </React.Suspense>
      </SettingsRow>
      {/* What counts as the site's result (owner ruling Q-S10, 15 Nov): each with Remove, and the panel's opener. */}
      <SettingsRow id="settings-what-counts" label={WHAT_COUNTS.settingsLabel} help={WHAT_COUNTS.settingsHelp}>
        <WhatCountsSetting ws={ws} />
      </SettingsRow>
      <SettingsRow
        id="settings-report-zone"
        label="Report time zone"
        help="The clock your reports count days in: where each day starts and ends, and the time beside every number. Changing it recounts past days for everyone on this site."
      >
        <ReportZone ws={ws} you={you} teamState={teamState} />
      </SettingsRow>
      {RECORDING.map((r) => (
        <SettingsRow key={r.kind} id={`settings-${r.kind}`} label={r.label} help={r.help}>
          <Switch flags={flags} kind={r.kind} />
        </SettingsRow>
      ))}
      <Typography
        variant="caption"
        component="p"
        sx={{ m: 0, px: GUTTER, py: 1.5, color: 'text.secondary', borderTop: '1px solid', borderColor: 'divider', bgcolor: 'background.default' }}
      >
        These can&apos;t be changed from the dashboard yet.
      </Typography>
      <SettingsRow id="settings-capture" label={CAPTURE.label} help={CAPTURE.help}>
        <CaptureSetting ws={ws} reload={reload} />
      </SettingsRow>
    </SettingsSection>
  );
}

SiteSection.propTypes = {
  flags: PropTypes.object.isRequired,
  reload: PropTypes.number,
  teamState: PropTypes.string,
  ws: PropTypes.string,
  wsName: PropTypes.string,
  you: PropTypes.object,
};
