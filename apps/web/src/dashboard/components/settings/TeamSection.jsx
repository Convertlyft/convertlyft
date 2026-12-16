import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import { connectCall } from '../../internals/connect-call';
import {
  TEAM_FIND_AT,
  TEAM_PAGE,
  canManageTeam,
  countLine,
  filterTeam,
  mayChangeInvite,
  mayChangeSeat,
  tabCounts,
  teamRows,
} from '../../internals/settingsPage';
import { CantLoad, GUTTER, RowSkeleton, SettingsSection } from './SettingsRow';
import { EditRightsDialog, InviteDialog, RemoveDialog, copy } from './TeamDialogs';
import { TeamList, TeamTable } from './TeamPeople';
import { refusalReason, withStepUp } from '../../internals/two-step';
import { useStepUp } from './StepUpDialog';
import { optimistic } from '../../internals/undoToasts';

// SETTINGS → TEAM, first on the page (redesign, app audit 2026-09-30). Inviting
// is the main action, so its button is in the section's header and is the page's
// only contained button; Home's "Invite someone" lands here. The listing is read
// ONCE, by SettingsGrid, and handed down with `you`.
//
// CONTROLS FOLLOW THE VIEWER'S OWN SEAT (canManageTeam, mayChangeSeat,
// mayChangeInvite): a seat that cannot change the team is shown the team and no
// buttons, rather than buttons that would answer 403.
//
// TWO THINGS THIS SECTION DOES NOT OFFER, and why:
//  - "Copy link" on an older invite row. The server keeps only a hash of each
//    link, so the link can be copied when it is minted — after Invite or
//    Resend — and never read back later.
//  - "Make Owner". Handing ownership over has no endpoint yet.

const fmt = (n) => n.toLocaleString('en-US');

export default function TeamSection({ ws, wsName, team: read, error, onChanged }) {
  const theme = useTheme();
  // Decided once on the client, so a phone never draws the table first; a test
  // render (no matchMedia) draws the table.
  const wide = useMediaQuery(theme.breakpoints.up('md'), { noSsr: true, defaultMatches: true });
  const [filter, setFilter] = React.useState('all');
  const [query, setQuery] = React.useState('');
  const [shown, setShown] = React.useState(TEAM_PAGE);
  const [inviting, setInviting] = React.useState(false);
  const [editing, setEditing] = React.useState(null);
  const [removing, setRemoving] = React.useState(null);
  const [notice, setNotice] = React.useState(null);
  // L8: a removal or a cancelled invite leaves the list at once; a refusal puts it back.
  const [gone, setGone] = React.useState(() => new Set());
  const team = React.useMemo(() => (read && gone.size
    ? { ...read, members: (read.members ?? []).filter((m) => !gone.has(`p:${m.user_id}`)), invites: (read.invites ?? []).filter((i) => !gone.has(`i:${i.id}`)) }
    : read), [read, gone]);
  const now = React.useMemo(() => Date.now(), [team]);

  const you = team?.you;
  const manage = canManageTeam(you);
  const stepUp = useStepUp();

  // An owner's change on a sign-in without the second factor is refused with
  // `mfa_required`; withStepUp asks for the code in place and sends it again.
  // Whatever still fails is an ERROR, said as one (owner bug report 2026-10-14:
  // a grey line at the top of the card read as "Remove did nothing").
  const post = async (body, success) => {
    const res = await withStepUp(() => connectCall('/connect/team', { method: 'POST', body: { ws, ...body } }), stepUp.ask);
    if (res.status === 200) {
      setNotice(success(res.body));
      onChanged();
    } else {
      setNotice({
        error: true,
        text: typeof res.body?.error === 'string' ? `That didn't go through: ${refusalReason(res.body.error)}.` : "That didn't go through.",
      });
    }
  };

  // L8: the same write, shown before the answer. No Undo: a removed person or a cancelled link
  // cannot be put back by a reverse write (each needs a new invite, and an email).
  const drop = (key, body, message, what) => {
    const mark = (on) => setGone((g) => { const n = new Set(g); if (on) n.add(key); else n.delete(key); return n; });
    setNotice(null);
    return optimistic({
      apply: () => mark(true),
      revert: () => mark(false),
      send: () => withStepUp(() => connectCall('/connect/team', { method: 'POST', body: { ws, ...body }, keepalive: true }), stepUp.ask),
      ok: (res) => res.status === 200,
      refusal: (res) => (typeof res.body?.error === 'string' ? `That didn't go through: ${refusalReason(res.body.error)}.` : "That didn't go through."),
      message,
      what,
    }).then((ok) => ok && onChanged());
  };

  const remove = () => {
    const seat = removing;
    setRemoving(null);
    return drop(`p:${seat.user_id}`, { action: 'remove', user_id: seat.user_id }, (res) => (res.body?.emailed
      ? `${seat.email} no longer has access. We emailed them to say so.`
      : `${seat.email} no longer has access. The email telling them didn't send.`), `remove ${seat.email}`);
  };

  const resend = (invite) =>
    post({ action: 'resend', invite_id: invite.id }, (body) => ({
      text: body?.emailed
        ? `A new invite was emailed to ${invite.email}. The old link no longer works.`
        : `We couldn't send the email to ${invite.email}. Copy the new link and send it yourself.`,
      link: body?.link,
    }));

  /** What the viewer may do on one row: Resend on the row, the rest behind "…". */
  const acts = (row) => {
    if (row.kind === 'invite') {
      if (!mayChangeInvite(you, row)) return { resend: null, menu: [] };
      return {
        resend: () => resend(row),
        menu: [
          ...(row.status === 'expired' ? [] : [{ label: 'Edit', run: () => setEditing({ kind: 'invite', ...row }) }]),
          {
            label: 'Cancel invite',
            danger: true,
            run: () => drop(`i:${row.id}`, { action: 'cancel', invite_id: row.id }, `The invite to ${row.email} is cancelled. Its link no longer works.`, `cancel the invite to ${row.email}`),
          },
        ],
      };
    }
    return mayChangeSeat(you, row)
      // QA-130: kind after the spread, or the row's own kind 'person' wins and Save sends edit_invite.
      ? { resend: null, menu: [{ label: 'Edit rights', run: () => setEditing({ ...row, kind: 'seat' }) }, { label: 'Remove', danger: true, run: () => setRemoving(row) }] }
      : { resend: null, menu: [] };
  };

  const rows = React.useMemo(() => teamRows(team), [team]);
  const paged = rows.length > TEAM_FIND_AT;
  const matching = paged ? filterTeam(rows, filter, query) : rows;
  const visible = paged ? matching.slice(0, shown) : matching;
  const counts = tabCounts(rows);
  const count = team ? countLine(team) : null;
  const pick = (next) => {
    setFilter(next);
    setShown(TEAM_PAGE);
  };

  let body;
  if (error && !team) {
    body = (
      <Box sx={{ px: GUTTER, py: 1.75, borderTop: '1px solid', borderColor: 'divider' }}>
        <CantLoad>Can&apos;t load the team right now.</CantLoad>
      </Box>
    );
  } else if (!team) {
    body = (
      <Box sx={{ px: GUTTER, py: 1.75, borderTop: '1px solid', borderColor: 'divider' }}>
        <RowSkeleton lines={3} />
      </Box>
    );
  } else {
    body = (
      <>
        <Typography variant="body2" sx={{ px: GUTTER, pb: 1.75, mt: -0.5 }}>
          {paged && count.expired ? (
            <>
              {count.lead}, and{' '}
              <Link component="button" type="button" variant="body2" onClick={() => pick('invites')} sx={{ verticalAlign: 'baseline' }}>
                {count.expired}
              </Link>
              {count.open ? ` and ${count.open}` : ''}.
            </>
          ) : (
            count.text
          )}
        </Typography>
        {notice ? (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', px: GUTTER, pb: 1.5 }}>
            <Typography
              variant="body2"
              role={notice.error ? 'alert' : 'status'}
              sx={{ color: notice.error ? 'error.main' : 'text.primary', fontWeight: notice.error ? 600 : 400 }}
            >
              {notice.text}
            </Typography>
            {notice.link ? (
              <Button size="small" onClick={() => copy(notice.link)}>
                Copy link
              </Button>
            ) : null}
          </Stack>
        ) : null}
        {paged ? (
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            sx={{ alignItems: { sm: 'center' }, gap: { xs: 1, sm: 2.5 }, px: GUTTER, py: 1, borderTop: '1px solid', borderColor: 'divider' }}
          >
            <TextField
              type="search"
              size="small"
              placeholder="Find someone by email"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setShown(TEAM_PAGE);
              }}
              slotProps={{ htmlInput: { 'aria-label': 'Find someone by email' } }}
              sx={{ width: { xs: '100%', sm: 240 } }}
            />
            <Tabs value={filter} onChange={(_, v) => pick(v)} aria-label="Show" variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile sx={{ minHeight: 36, '& .MuiTabs-scrollButtons.Mui-disabled': { width: 0 } }}>
              <Tab value="all" label={`All ${fmt(counts.all)}`} sx={{ minHeight: 36 }} />
              <Tab value="people" label={`People ${fmt(counts.people)}`} sx={{ minHeight: 36 }} />
              <Tab value="invites" label={`Invites ${fmt(counts.invites)}`} sx={{ minHeight: 36 }} />
            </Tabs>
          </Stack>
        ) : null}
        <Box sx={{ borderTop: '1px solid', borderColor: 'divider' }}>
          {visible.length === 0 ? (
            <Typography variant="body2" sx={{ color: 'text.secondary', px: GUTTER, py: 1.75 }}>
              No one here matches “{query.trim()}”.
            </Typography>
          ) : wide ? (
            <TeamTable rows={visible} youId={you?.user_id} acts={acts} now={now} />
          ) : (
            <TeamList rows={visible} youId={you?.user_id} acts={acts} now={now} />
          )}
        </Box>
        {paged && visible.length > 0 ? (
          <Stack
            direction="row"
            sx={{ alignItems: 'center', justifyContent: 'space-between', px: GUTTER, py: 0.75, borderTop: '1px solid', borderColor: 'divider' }}
          >
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Showing {fmt(visible.length)} of {fmt(matching.length)}
            </Typography>
            {visible.length < matching.length ? (
              <Button size="small" onClick={() => setShown(shown + TEAM_PAGE)}>
                Show {TEAM_PAGE} more
              </Button>
            ) : null}
          </Stack>
        ) : null}
        {(team.members ?? []).length === 1 && (team.invites ?? []).length === 0 ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', px: GUTTER, py: 1.75, borderTop: '1px solid', borderColor: 'divider' }}>
            Just you so far.
          </Typography>
        ) : null}
      </>
    );
  }

  return (
    <SettingsSection
      id="team"
      title="Team"
      caption={`Who can see ${wsName} and what each person can change. Everyone here can see every page of this dashboard.`}
      action={
        team && manage ? (
          <Button variant="contained" size="small" onClick={() => setInviting(true)} sx={{ minHeight: { xs: 44, md: 0 } }}>
            Invite someone
          </Button>
        ) : null
      }
    >
      {body}
      <InviteDialog open={inviting} onClose={() => setInviting(false)} ws={ws} wsName={wsName} you={you} onDone={onChanged} askCode={stepUp.ask} />
      <EditRightsDialog target={editing} onClose={() => setEditing(null)} ws={ws} you={you} onDone={onChanged} askCode={stepUp.ask} />
      <RemoveDialog seat={removing} wsName={wsName} onKeep={() => setRemoving(null)} onRemove={remove} />
      {stepUp.dialog}
    </SettingsSection>
  );
}

TeamSection.propTypes = {
  error: PropTypes.bool,
  onChanged: PropTypes.func.isRequired,
  team: PropTypes.object,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
