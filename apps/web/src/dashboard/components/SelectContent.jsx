import * as React from 'react';
import { memo } from 'react';
import PropTypes from 'prop-types';
import MuiAvatar from '@mui/material/Avatar';
import MuiListItemAvatar from '@mui/material/ListItemAvatar';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import MenuItem from '@mui/material/MenuItem';
import ListItemText from '@mui/material/ListItemText';
import ListSubheader from '@mui/material/ListSubheader';
import Skeleton from '@mui/material/Skeleton';
import Select, { selectClasses } from '@mui/material/Select';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { styled } from '@mui/material/styles';
import DevicesRoundedIcon from '@mui/icons-material/DevicesRounded';
import { SEVERITIES } from '../internals/severity';
import { createWorkspace } from '../internals/workspace-create';


const Avatar = styled(MuiAvatar)(({ theme }) => ({
  width: 28,
  height: 28,
  backgroundColor: (theme.vars || theme).palette.background.paper,
  color: (theme.vars || theme).palette.text.secondary,
  border: `1px solid ${(theme.vars || theme).palette.divider}`,
}));

const ListItemAvatar = styled(MuiListItemAvatar)({
  minWidth: 0,
  marginRight: 12,
});

/** The switcher value that opens the create dialog rather than selecting a workspace. */
const CREATE = '__create_workspace__';

/**
 * CREATE WORKSPACE (TEAM-INVITES S6, §5.4, Q24) — one click from the switcher
 * for everyone, including someone who joined only through an invite.
 *
 * Copied from Pitch's create screen: one name field, one button, a hint line
 * (docs/design/revamp/refs/team/pitch-create-workspace/002-create-workspace.jpg).
 * Left out: Pitch's "What will you use it for?" question, and its full-page
 * takeover — this is a dialog over the page the person was on.
 *
 * S34: the SEO room opens it too, for a free scan of a site the person has no
 * workspace for — `site` (a bare host) fills the name and becomes the new
 * workspace's address, and `onCreated` runs before the page reloads.
 */
export function CreateWorkspaceDialog({ open, onClose, site = /** @type {string | null} */ (null), onCreated = /** @type {((id: string) => void) | null} */ (null) }) {
  const [name, setName] = React.useState(site ?? '');
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState(null);

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    const result = await createWorkspace(name, undefined, site ? `https://${site}` : null);
    if (!result.ok) {
      setBusy(false);
      setProblem(result.message);
      return;
    }
    onCreated?.(result.workspaceId);
    // A full load, so the workspace list is read again and includes this one;
    // a new workspace starts where every new workspace starts, at Install.
    window.location.hash = `#/install?ws=${result.workspaceId}`;
    window.location.reload();
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>Create a workspace</DialogTitle>
      <DialogContent>
        <TextField
          label="Workspace name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
          fullWidth
          sx={{ mt: 1 }}
        />
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
          {site ? `Its site will be https://${site}. ` : ''}Most people use the site&apos;s name. You will be its owner.
        </Typography>
        {problem ? (
          <Typography variant="body2" role="alert" sx={{ color: SEVERITIES.warn.ink, mt: 1 }}>
            {problem}
          </Typography>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={busy || name.trim().length === 0} onClick={submit}>
          {busy ? 'Creating…' : 'Create workspace'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

CreateWorkspaceDialog.propTypes = {
  onClose: PropTypes.func.isRequired,
  onCreated: PropTypes.func,
  open: PropTypes.bool.isRequired,
  site: PropTypes.string,
};

function SelectContent({ ws, workspaces, onWsChange }) {
  const [creating, setCreating] = React.useState(false);
  // Most recently active first; workspaces with no sessions yet sink to the
  // bottom (session totals break ties). The roster comes from /workspaces —
  // [removed when published: a note that named a real site or a private business detail]
  // missing from the picker.
  const list = (workspaces ?? [])
    .slice()
    .sort(
      (a, b) =>
        (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '') || (b.sessions ?? 0) - (a.sessions ?? 0),
    );

  return (
    <>
      <Select
        labelId="workspace-select"
        id="workspace-select"
        value={ws ?? ''}
        onChange={(event) => {
          if (event.target.value === CREATE) setCreating(true);
          else onWsChange?.(event.target.value);
        }}
        displayEmpty
        // NOT slotProps.htmlInput. Select's html input is the hidden,
        // aria-hidden one that carries the form value; the control a reader
        // actually lands on is the role="combobox" div, and this is the prop
        // that names it. (`inputProps` reached that same element, and only
        // here — MUI v9 discards the spelling on every other component, so no
        // file keeps it. apps/web/tests/polish-guard.test.ts has the numbers.)
        SelectDisplayProps={{ 'aria-label': 'Select workspace' }}
        fullWidth
        sx={{
          maxHeight: 56,
          width: 215,
          '&.MuiList-root': {
            p: '8px',
          },
          [`& .${selectClasses.select}`]: {
            display: 'flex',
            alignItems: 'center',
            gap: '2px',
            pl: 1,
          },
          // CVL-580: a name too long for the box ends in "…" instead of being sliced mid-letter.
          [`& .${selectClasses.select} .MuiListItemText-root`]: { minWidth: 0 },
          [`& .${selectClasses.select} .MuiListItemText-primary`]: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        }}
      >
        <ListSubheader sx={{ pt: 0 }}>Workspaces</ListSubheader>
        {/* CVL-445 (/demo CLS): before the roster answers, the box shows the open workspace's two-line shape, so the
            menu and the page beside it do not move down when the name and visit count arrive. Never listed, and disabled
            so the open menu's keys skip it (review of #1526: it is the selected item, so focus would land on it). */}
        {ws && !list.some((w) => w.id === ws) ? (
          <MenuItem value={ws} disabled sx={{ display: 'none' }}>
            <ListItemAvatar>
              <Avatar alt="">
                <DevicesRoundedIcon sx={{ fontSize: '1rem' }} />
              </Avatar>
            </ListItemAvatar>
            <ListItemText primary={<Skeleton variant="text" width={110} />} secondary={<Skeleton variant="text" width={90} />} />
          </MenuItem>
        ) : null}
        {list.map((w) => (
          <MenuItem key={w.id} value={w.id}>
            <ListItemAvatar>
              <Avatar alt={w.name}>
                <DevicesRoundedIcon sx={{ fontSize: '1rem' }} />
              </Avatar>
            </ListItemAvatar>
            {/* CVL-580: the 215px box cuts a long site name; the whole name is on hover (and in the open list). */}
            <ListItemText primary={w.name} slotProps={{ primary: { title: w.name } }} secondary={`${Number(w.sessions ?? 0).toLocaleString('en-US')} visits in all`} />
          </MenuItem>
        ))}
        <Divider />
        <MenuItem value={CREATE}>
          <ListItemText primary="+ Create workspace" />
        </MenuItem>
      </Select>
      <CreateWorkspaceDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

SelectContent.propTypes = {
  onWsChange: PropTypes.func,
  workspaces: PropTypes.array,
  ws: PropTypes.string,
};

// L10: a room switch leaves this alone — its props are stable (memoised data, useCallback handlers).
export default memo(SelectContent);
