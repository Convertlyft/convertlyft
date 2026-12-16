import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { useLiveJson, LiveState } from '../../internals/useLiveJson';
import { NO_TITLE, countLine } from '../../internals/errorsCopy';
import {
  CANCEL,
  LIKE_THIS,
  LIKE_THIS_CONFIRM,
  LIKE_THIS_INTRO,
  LIKE_THIS_NONE,
  LIKE_THIS_TITLE,
  LIVE,
  LIVE_WHY,
  MENU_LABEL,
  MERGE,
  MERGE_INTO,
  MERGE_INTRO,
  MERGE_NONE,
  MERGE_TITLE,
  SET_ASIDE_CHOICES,
  SIMILAR_WHAT,
  UNMERGE,
  likeThisHost,
  likeThisMessage,
  refOf,
  similarCount,
} from '../../internals/errorsDetailCopy';
import { MERGE_LIMIT } from '../../internals/errorsDetailWords';

// One error's three-dot menu (Task 19; spec §9.2, §9.3): GitHub's three blocks, the highest-commitment
// action separated at the bottom — set aside (its three forms, and "everything like this") · merge ·
// "It's live". Every item is a write the page holds for its undo toast (IssueDetail.jsx); this file
// only decides which items an issue gets and asks the two questions that need an answer first (which
// rule, which error to merge into).

const MAX_RULE_VALUE = 200; // the route keeps this much of a rule (apps/connect-server/lib/errors-routes.ts)

/** The menu's three blocks for this issue. A merged-away error counts in the other one, so unmerging is
 *  all it offers; a set-aside one is not set aside again, and its one action — "Bring it back" — is the
 *  doors' (fix round 1: one control, not a second copy here); a resolved or set-aside one has nothing
 *  to mark live. */
export function menuBlocks(detail) {
  const issue = detail?.issue ?? {};
  if (issue.mergedInto) {
    return [{ block: 'set_aside', items: [] }, { block: 'merge', items: [{ key: 'unmerge', label: UNMERGE }] }, { block: 'live', items: [] }];
  }
  const first = issue.setAside
    ? []
    : [...SET_ASIDE_CHOICES.map((c) => ({ key: c.form, label: c.label })), { key: 'like_this', label: LIKE_THIS }];
  const live = issue.setAside || issue.status === 'resolved' ? [] : [{ key: 'live', label: LIVE, why: LIVE_WHY }];
  return [{ block: 'set_aside', items: first }, { block: 'merge', items: [{ key: 'merge', label: MERGE }] }, { block: 'live', items: live }];
}

const hostOf = (url) => {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) return null;
  try {
    return new URL(url.trim()).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
};

/**
 * "Set aside everything like this" (§9.3, Q12): the two rules ingest can match (error-ingest.ts
 * `matchOwnerRule`), in plain words — what an exception SAYS (its message, without the type; a file or a
 * request says nothing a rule can match), and the host its first stack frame or failed URL is on — the
 * first, because that is the one ingest matches. That host is never offered when it is one of the site's
 * own (the payload's `siteHosts`, apex and www): an app's or a platform's file is often served from the
 * site's own address, and a rule on it would set aside every error the site has, its own code included.
 * The route refuses it too (errors-routes.ts); this keeps the choice off the screen.
 */
export function likeThisChoices(detail) {
  const issue = detail?.issue ?? {};
  const out = [];
  if (issue.kind === 'exception' && issue.title) {
    const m = /^([A-Za-z_$][\w$]*): ([\s\S]*)$/.exec(issue.title);
    const message = (m ? m[2] : issue.title).trim().slice(0, MAX_RULE_VALUE);
    if (message) out.push({ match: 'message', value: message, label: likeThisMessage(message) });
  }
  const event = detail?.latestEvent;
  const host = issue.kind === 'exception'
    ? (event?.frames ?? []).map((f) => hostOf(f.file)).find(Boolean) ?? null
    : hostOf(event?.url);
  const own = new Set((detail?.siteHosts ?? []).map((h) => String(h).toLowerCase()));
  if (host && !own.has(host)) out.push({ match: 'host', value: host, label: likeThisHost(host, issue.kind) });
  return out;
}

function LikeThisDialog({ detail, open, onClose, onRule }) {
  const choices = likeThisChoices(detail);
  const [picked, setPicked] = React.useState(0);
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="like-this-title">
      <DialogTitle id="like-this-title">{LIKE_THIS_TITLE}</DialogTitle>
      <DialogContent>
        {choices.length === 0 ? (
          <Typography variant="body2">{LIKE_THIS_NONE}</Typography>
        ) : (
          <>
            <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>{LIKE_THIS_INTRO}</Typography>
            <RadioGroup value={String(picked)} onChange={(e) => setPicked(Number(e.target.value))}>
              {choices.map((c, i) => (
                <FormControlLabel key={c.match} value={String(i)} control={<Radio />} label={c.label} sx={{ overflowWrap: 'anywhere' }} />
              ))}
            </RadioGroup>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>{CANCEL}</Button>
        {choices.length > 0 && (
          <Button variant="contained" onClick={() => onRule(choices[picked] ?? choices[0])}>{LIKE_THIS_CONFIRM}</Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
LikeThisDialog.propTypes = { detail: PropTypes.object.isRequired, onClose: PropTypes.func.isRequired, onRule: PropTypes.func.isRequired, open: PropTypes.bool };

/** The suggestions come from GET /connect/errors/similar — read only while the dialog is open. */
function MergeDialog({ ws, fingerprint, open, onClose, onMerge }) {
  const url = open ? `${CONNECT_BASE}/connect/errors/similar?ws=${ws}&fingerprint=${encodeURIComponent(fingerprint)}` : null;
  const { data, error } = useLiveJson(url);
  const rows = Array.isArray(data?.issues) ? data.issues : [];
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="merge-title" fullWidth maxWidth="sm">
      <DialogTitle id="merge-title">{MERGE_TITLE}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
          {MERGE_INTRO} {MERGE_LIMIT}
        </Typography>
        <LiveState error={error} loading={open && !data && !error} what={SIMILAR_WHAT} />
        {data && rows.length === 0 && <Typography variant="body2">{MERGE_NONE}</Typography>}
        <Stack component="ul" spacing={1} sx={{ p: 0, m: 0, listStyle: 'none' }}>
          {rows.map((r) => (
            <Stack component="li" key={r.fingerprint} direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
              <ListItemText
                primary={r.title || NO_TITLE}
                secondary={`${refOf(r.fingerprint)} · ${similarCount(countLine(r.kind, r.event_count))}`}
                sx={{ overflowWrap: 'anywhere', m: 0 }}
              />
              <Button size="small" variant="outlined" onClick={() => onMerge(r.fingerprint)} sx={{ flex: 'none' }}>
                {MERGE_INTO}
              </Button>
            </Stack>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>{CANCEL}</Button>
      </DialogActions>
    </Dialog>
  );
}
MergeDialog.propTypes = {
  fingerprint: PropTypes.string.isRequired,
  onClose: PropTypes.func.isRequired,
  onMerge: PropTypes.func.isRequired,
  open: PropTypes.bool,
  ws: PropTypes.string.isRequired,
};

/**
 * `onAct(key, extra)` is IssueDetail's: `key` is a menu item's (a set-aside form, `unmerge`, `live`),
 * `rule` with the chosen rule, or `merge` with the target's fingerprint. `disabled` while a held write's
 * undo toast is open, so a second action cannot silently send the first.
 */
export default function IssueMenu({ detail, ws, onAct, disabled = false }) {
  const [anchor, setAnchor] = React.useState(null);
  const [dialog, setDialog] = React.useState(null); // 'like_this' | 'merge' | null
  const menuId = React.useId();
  const blocks = menuBlocks(detail).filter((b) => b.items.length > 0);
  const pick = (key) => {
    setAnchor(null);
    if (key === 'like_this' || key === 'merge') setDialog(key);
    else onAct(key);
  };
  return (
    <>
      <IconButton
        aria-label={MENU_LABEL}
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        aria-controls={menuId}
        disabled={disabled}
        onClick={(e) => setAnchor(e.currentTarget)}
        size="small"
      >
        <MoreHorizRoundedIcon />
      </IconButton>
      <Menu id={menuId} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {blocks.flatMap((b, i) => [
          i > 0 ? <Divider key={`d-${b.block}`} /> : null,
          ...b.items.map((it) => (
            <MenuItem key={it.key} onClick={() => pick(it.key)} data-block={b.block}>
              <ListItemText primary={it.label} secondary={it.why} />
            </MenuItem>
          )),
        ]).filter(Boolean)}
      </Menu>
      <LikeThisDialog
        detail={detail}
        open={dialog === 'like_this'}
        onClose={() => setDialog(null)}
        onRule={(rule) => { setDialog(null); onAct('rule', rule); }}
      />
      <MergeDialog
        ws={ws}
        fingerprint={detail.issue.fingerprint}
        open={dialog === 'merge'}
        onClose={() => setDialog(null)}
        onMerge={(into) => { setDialog(null); onAct('merge', into); }}
      />
    </>
  );
}

IssueMenu.propTypes = {
  detail: PropTypes.object.isRequired,
  disabled: PropTypes.bool,
  onAct: PropTypes.func.isRequired,
  ws: PropTypes.string.isRequired,
};
