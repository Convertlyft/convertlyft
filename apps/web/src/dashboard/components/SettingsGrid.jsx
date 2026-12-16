import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import { CONNECT_BASE } from '../internals/channels-logic';
import { SECTIONS, signedInLine } from '../internals/settingsPage';
import { useLiveJson } from '../internals/useLiveJson';
import TeamSection from './settings/TeamSection';
import SiteSection from './settings/SiteSection';
import KeptOutSection from './settings/KeptOutSection';
import PageTypeRules from './settings/PageTypeRules';

// Page types PT24: its own chunk, fetched when Settings opens.
const YourPageTypes = React.lazy(() => import('./settings/YourPageTypes'));
// CVL-750 S2: Business facts, its own chunk, fetched when Settings opens; drawn only while it is on for the site.
const BusinessFactsSection = React.lazy(() => import('./settings/BusinessFactsSection'));
import TwoStepSection from './settings/TwoStepSection';
import LeaveSection from './settings/LeaveSection';
import { RowSkeleton, SettingsSection } from './settings/SettingsRow';
import TelegramRow from './settings/TelegramRow';
import { ROOMS } from '../../../../../packages/db/src/owner-words';

// Q51: its own chunk, fetched when Settings opens, so the dashboard's entry chunk stays flat.
const RecordingPathsSection = React.lazy(() => import('./settings/RecordingPathsSection'));
// CVL-388 S9-3 (owner): the alert settings live here now — the Alerts tab is gone (#/alerts opens this section).
const AlertsGrid = React.lazy(() => import('./AlertsGrid'));

// SETTINGS, REDESIGNED (app audit 2026-09-30, 06-follow-up/settings). One job:
// let the person in charge of one site see and change who can see it and what
// each person may change, and see what Convertlyft reads and records from that
// site and what it keeps out of the numbers. Three sections in one column —
// Team, This site, Kept out of your numbers — instead of seven always-open cards.
//
// GONE, and why (brief "remove"): the Task board activity card (account-wide on
// a one-site page; the Tasks board itself folded into What to do in CVL-388 S9-3), the
// Telegram card that only said the bot was not set up (the row comes back where
// the bot is — TelegramRow, on Email updates since CVL-388 S23), the "Member" chips, the tag attributes and the
// preview/prod sentence, and the long failure sentence repeated in every card.
//
// /connect/team is read ONCE here and handed down: it names the person at the
// top, decides every seat-bound control, and is the page's signal that the
// connect service is down (one red notice, then a short line per section). The
// recording switches come from /flags, a different service, so they still read
// when /connect does not.

export default function SettingsGrid({ ws, wsName, workspaces = [], params = {}, onNavigate = undefined }) {
  const [reload, setReload] = React.useState(0);
  const [teamVersion, setTeamVersion] = React.useState(0);
  const team = useLiveJson(`${CONNECT_BASE}/connect/team?ws=${ws}`, { reread: `${reload}-${teamVersion}` });
  const flags = useLiveJson(`/flags?ws=${ws}`);

  // A refresh after a change keeps the list on screen until the new one lands.
  const last = React.useRef({ ws: null, data: null });
  if (team.data) last.current = { ws, data: team.data };
  const teamData = team.data ?? (last.current.ws === ws && !team.error ? last.current.data : null);
  const down = team.error && !teamData;
  const teamState = teamData ? 'ready' : down ? 'down' : 'loading';
  const you = teamData?.you;
  const who = signedInLine(teamData);

  // The pages that send people here name a section (&section=); it is scrolled to
  // once the team has settled, because the team is what moves everything below it.
  const section = params?.section;
  const settled = teamState !== 'loading';
  React.useEffect(() => {
    if (!settled || !SECTIONS.includes(section)) return;
    const el = document.getElementById(section);
    el?.scrollIntoView({ block: 'start' });
    el?.closest('[role="group"]')?.querySelector('select')?.focus({ preventScroll: true });
  }, [section, settled]);
  const jump = (id) => document.getElementById(id)?.scrollIntoView({ block: 'start' });
  // An "On this page" link also moves focus to its section's heading, so a keyboard or screen-reader user
  // lands there too (a scroll alone announces nothing). tabindex -1: focusable by script, not in the Tab order.
  const jumpTo = (id) => {
    jump(id);
    const h = document.getElementById(`${id}-h`);
    if (!h) return;
    h.setAttribute('tabindex', '-1');
    h.focus({ preventScroll: true });
  };
  // #984 PRE-PASS QA-062: arriving at Alerts from another room (#/alerts), the page above it is still filling in
  // when the jump above runs (on a phone it ended at the footer), so it jumps again once the Alerts block is in.
  const onAlertsReady = React.useCallback(() => { if (section === 'alerts') jump('alerts'); }, [section]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    // As wide as the header row, like every other room (tests/page-width.test.ts).
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ overflowWrap: 'anywhere' }}>
        {ROOMS.settings.heading} — {wsName}
      </Typography>
      {who ? (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5, overflowWrap: 'anywhere' }}>
          {who}
        </Typography>
      ) : null}
      <Box component="nav" aria-label="On this page" sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center' }}>
        {[
          ['team', 'Team'],
          ['site', 'This site'],
          ['kept-out', 'Kept out of your numbers'],
          ['page-type-rules', 'Page type rules'],
          ['recording-paths', 'Pages to mask / skip'],
          ['two-step', 'Two-step sign-in'],
        ].map(([id, label], i) => (
          <React.Fragment key={id}>
            {i ? (
              <Typography component="span" variant="caption" aria-hidden="true" sx={{ mx: 1, color: 'text.disabled' }}>
                ·
              </Typography>
            ) : null}
            <Link component="button" type="button" variant="caption" onClick={() => jumpTo(id)} sx={{ color: 'text.secondary', py: { xs: 0.5, md: 0 } }}>
              {label}
            </Link>
          </React.Fragment>
        ))}
        {/* Plans & billing is its own room (pricing spec §5.1: Settings → Plans & billing). */}
        <Typography component="span" variant="caption" aria-hidden="true" sx={{ mx: 1, color: 'text.disabled' }}>
          ·
        </Typography>
        <Link component="button" type="button" variant="caption" onClick={() => onNavigate?.('billing')} sx={{ color: 'text.secondary', py: { xs: 0.5, md: 0 } }}>
          Plans &amp; billing
        </Link>
      </Box>
      {down ? (
        <Alert
          severity="error"
          variant="outlined"
          sx={{ mt: 2, alignItems: 'center' }}
          action={
            <Button size="small" variant="outlined" color="inherit" onClick={() => setReload((n) => n + 1)} sx={{ whiteSpace: 'nowrap', flex: 'none' }}>
              Try again
            </Button>
          }
        >
          We can&apos;t reach the part of Convertlyft that holds your team, site address, devices and rules. Nothing is
          lost and nothing you did caused it — try again in a moment.
        </Alert>
      ) : null}
      <Stack spacing={2} sx={{ mt: 2 }}>
        <TeamSection ws={ws} wsName={wsName} team={teamData} error={down} onChanged={() => setTeamVersion((v) => v + 1)} />
        <SiteSection ws={ws} wsName={wsName} you={you} teamState={teamState} flags={flags} reload={reload} />
        <Box id="alerts" sx={{ scrollMarginTop: 80 }}>
          <React.Suspense fallback={<RowSkeleton lines={3} />}>
            <AlertsGrid ws={ws} wsName={wsName} workspaces={workspaces} embedded onReady={onAlertsReady} />
          </React.Suspense>
          {/* CVL-388 S23: the site's Telegram chat gets the urgent alerts too, under the same budget. */}
          <Box sx={{ mt: 2 }}>
            <TelegramRow ws={ws} />
          </Box>
        </Box>
        <KeptOutSection ws={ws} you={you} teamState={teamState} reload={reload} />
        {/* Page types PT9: the rules made with "Are all pages under …?" in the Page types room. */}
        <PageTypeRules ws={ws} team={teamData} teamState={teamState} reload={reload} />
        {/* Page types PT24: the owner's own page types, each under a built-in one. */}
        <React.Suspense fallback={null}>
          <YourPageTypes ws={ws} team={teamData} teamState={teamState} reload={reload} />
        </React.Suspense>
        <React.Suspense fallback={null}>
          <BusinessFactsSection ws={ws} team={teamData} />
        </React.Suspense>
        <React.Suspense
          fallback={
            <SettingsSection id="recording-paths" title="Pages to mask / skip in recordings" caption="Hide the address of private pages, or leave them out completely.">
              <RowSkeleton lines={3} />
            </SettingsSection>
          }
        >
          <RecordingPathsSection ws={ws} you={you} teamState={teamState} reload={reload} />
        </React.Suspense>
        <TwoStepSection />
        {/* Pricing v2 V8: close the account or delete everything — the account's owner, switch on only. */}
        <LeaveSection ws={ws} you={you} />
      </Stack>
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

SettingsGrid.propTypes = { onNavigate: PropTypes.func, params: PropTypes.object, workspaces: PropTypes.array, ws: PropTypes.string, wsName: PropTypes.string };
