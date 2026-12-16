import * as React from 'react';
import PropTypes from 'prop-types';
import dayjs from 'dayjs';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import ArchiveOutlinedIcon from '@mui/icons-material/ArchiveOutlined';
import DriveFileRenameOutlineOutlinedIcon from '@mui/icons-material/DriveFileRenameOutlineOutlined';
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded';
import ViewSidebarOutlinedIcon from '@mui/icons-material/ViewSidebarOutlined';
import { RenameDialog } from './AskDialogs';

// The saved conversations, newest activity first.
//
// This is the affordance Ask was missing entirely: answers lived in React state
// and a reload threw them away. A person who asked a good question yesterday
// had no way back to what the site told them, which is most of the value of
// asking at all.
//
// ORDERED BY ACTIVITY, NOT BY WHEN A THREAD WAS OPENED. A thread being worked
// in all morning sitting below one opened and abandoned is the list being
// wrong, and the server's own ORDER BY is what puts it right. Which DAY that
// was is said once per group — Today, Yesterday, then the date.
//
// AND EVERY ROW SAYS WHICH THREAD IT IS. Judged blind, round 7: inside one
// day, fifteen rows reading "How is my site doing?" are indistinguishable, and
// the group header cannot help — it is the same header for all of them. Each
// row carries a second line: the time it was last worked in, and a short
// preview of its last answer when the list payload carries one.
//
// THE BARE CLOCK IS NOT BACK. Round 3 removed a clock that sat under every
// title on a line of its own, saying only what the group header above it had
// already said. This is the fallback half of a line that is carrying
// something else, and the server is not changed to feed it: `/connect/ask/list`
// sends id, title, created_at and updated_at, and a preview is used if one
// ever appears.
//
// AND EVERY TITLE GETS THE WHOLE COLUMN. Rename and archive used to sit in the
// row's flex flow, so each title was cut to the same width and a history of
// four threads read "How is my site doin…" four times. They are out of the
// flow — absolute, revealed on hover and for the keyboard.
//
// AN ICON RAIL UNTIL ASKED OTHERWISE on a desktop, remembered per browser in
// both directions; a phone never collapses it because the rail is in a drawer
// there anyway.
//
// COLLAPSED, IT IS STILL CHROME. It used to be three bare glyphs floating in
// the left gutter with nothing to say they belonged to the page, and a tooltip
// is not a label to somebody who has not hovered yet. It is a bordered 56px
// column with a hairline against the thread, and the word under every glyph.

const RAIL_KEY = 'cvl.ask.rail';

/** The heading a row belongs under: Today, Yesterday, then the date. */
function groupOf(iso) {
  if (!iso) return 'Earlier';
  const d = dayjs(iso);
  if (d.isSame(dayjs(), 'day')) return 'Today';
  if (d.isSame(dayjs().subtract(1, 'day'), 'day')) return 'Yesterday';
  return d.isSame(dayjs(), 'year') ? d.format('MMM D') : d.format('MMM D, YYYY');
}

/** The rows in the order the server sent them, split where the day changes.
 *  The server's ORDER BY is the order; this only says where to put a heading. */
function groupRows(conversations) {
  const out = [];
  for (const row of conversations) {
    const label = groupOf(row.updated_at ?? row.created_at);
    const last = out[out.length - 1];
    if (last && last.label === label) last.rows.push(row);
    else out.push({ label, rows: [row] });
  }
  return out;
}

/** The preview of a thread's last answer, when the payload carries one.
 *  `/connect/ask/list` does not send one today (ask-store.ts,
 *  `listConversations`) and this file does not ask it to: an absent field
 *  costs the preview and nothing else. */
function previewOf(row) {
  const line = String(row.preview ?? row.last_answer ?? row.snippet ?? '').replace(/\s+/g, ' ').trim();
  return line.length > 72 ? `${line.slice(0, 71)}…` : line;
}

/** A row's second line: when it was last worked in, and what it last said.
 *  With no preview in the payload the time stands on its own — which is the
 *  whole of what degrades. */
function subtitleOf(row) {
  const at = row.updated_at ?? row.created_at;
  return [at ? dayjs(at).format('HH:mm') : '', previewOf(row)].filter(Boolean).join(' · ');
}

/** The remembered rail state. THE ICON STRIP IS THE DEFAULT: a first visit
 *  has no saved conversations, and a 264px list of nothing beside the
 *  answer column is width the answer should have had. Only a browser that
 *  stored "open" gets the list. Storage can be absent or refused; either way
 *  the strip is what shows. */
function readCollapsed() {
  try {
    return window.localStorage.getItem(RAIL_KEY) !== 'open';
  } catch {
    return true;
  }
}

function writeCollapsed(value) {
  try {
    window.localStorage.setItem(RAIL_KEY, value ? 'collapsed' : 'open');
  } catch {
    // Nothing to remember it with; the next visit shows the strip again.
  }
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/** One glyph of the collapsed strip, with its word underneath. The label is
 *  what makes the strip read as part of the page rather than as three buttons
 *  somebody left in the gutter. */
function RailGlyph({ icon, label, hint, onClick, disabled }) {
  return (
    <Tooltip title={hint} placement="right">
      <span>
        <ButtonBase
          aria-label={hint}
          onClick={onClick}
          disabled={disabled}
          sx={{
            flexDirection: 'column',
            gap: 0.25,
            width: 48,
            py: 0.75,
            borderRadius: '8px',
            color: 'text.secondary',
            transition: 'background-color 150ms ease-out',
            '&:hover': { bgcolor: 'action.hover', color: 'text.primary' },
            '&.Mui-disabled': { color: 'text.disabled' },
          }}
        >
          {icon}
          <Typography component="span" sx={{ fontSize: 10, lineHeight: '12px', letterSpacing: '0.01em' }}>
            {label}
          </Typography>
        </ButtonBase>
      </span>
    </Tooltip>
  );
}

RailGlyph.propTypes = {
  disabled: PropTypes.bool,
  hint: PropTypes.string,
  icon: PropTypes.node,
  label: PropTypes.string,
  onClick: PropTypes.func,
};

export default function AskRail({
  conversations,
  activeId,
  onSelect,
  onNew,
  onRename,
  onArchive,
  busy,
  collapsible = true,
  onSearch,
  searchQuery = '',
  searchCapped = false,
  searchWarning = null,
}) {
  // THE SEARCH BOX (T5.1). Titles on every keystroke, the deeper read after a
  // pause — both in askSearch.js. The rail only types and reads back. A
  // phrase is literal on the server (`strpos`, not `like`), so there is
  // nothing to escape and `100%` finds a per-cent sign.
  const searching = searchQuery.trim() !== '';
  const [collapsed, setCollapsed] = React.useState(() => (collapsible ? readCollapsed() : false));
  const [renaming, setRenaming] = React.useState(null);
  const shortcut = `${isMac() ? '⌘' : 'Ctrl'}+Shift+O`;

  const toggle = () => {
    setCollapsed((v) => {
      writeCollapsed(!v);
      return !v;
    });
  };

  // Ctrl/⌘+Shift+O opens a new conversation from anywhere on the page.
  React.useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'O' || e.key === 'o')) {
        e.preventDefault();
        if (!busy) onNew();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onNew]);

  const dialog = <RenameDialog row={renaming} onClose={() => setRenaming(null)} onSubmit={onRename} />;

  if (collapsed) {
    return (
      <Stack
        sx={{
          width: { xs: '100%', md: 56 },
          flexShrink: 0,
          gap: 0.5,
          alignItems: 'center',
          pt: 1,
          pr: { md: 1 },
          // The edge is what makes it chrome: a column with a hairline against
          // the thread, rather than glyphs adrift in white space.
          borderRight: { md: '1px solid' },
          borderColor: { md: 'divider' },
        }}
      >
        <RailGlyph
          label="New"
          hint={`New conversation · ${shortcut}`}
          onClick={onNew}
          disabled={busy}
          icon={<AddRoundedIcon fontSize="small" />}
        />
        <RailGlyph
          label="History"
          hint="Show saved conversations"
          onClick={toggle}
          icon={<HistoryRoundedIcon fontSize="small" />}
        />
        <RailGlyph
          label="Expand"
          hint="Expand the conversation list"
          onClick={toggle}
          icon={<ViewSidebarOutlinedIcon fontSize="small" />}
        />
        {dialog}
      </Stack>
    );
  }

  return (
    <Stack sx={{ width: { xs: '100%', md: 264 }, flexShrink: 0, gap: 1, minHeight: 0 }}>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
        <Button
          size="small"
          startIcon={<AddRoundedIcon />}
          onClick={onNew}
          disabled={busy}
          sx={{ justifyContent: 'flex-start', flexGrow: 1, color: 'text.secondary' }}
        >
          New conversation
          <Typography
            component="kbd"
            sx={(t) => ({ ml: 'auto', pl: 1, fontFamily: t.typography.fontFamilyMono, fontSize: 10, color: 'text.faint', display: { xs: 'none', md: 'inline' } })}
          >
            {shortcut}
          </Typography>
        </Button>
        {collapsible ? (
          <Tooltip title="Hide conversations">
            <IconButton size="small" aria-label="Hide conversations" onClick={toggle} sx={{ display: { xs: 'none', md: 'inline-flex' } }}>
              <ViewSidebarOutlinedIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        ) : null}
      </Stack>

      {onSearch ? (
        <Box sx={{ px: 0.5 }}>
          <TextField
            size="small"
            fullWidth
            type="search"
            placeholder="Find a conversation"
            value={searchQuery}
            onChange={(e) => onSearch(e.target.value)}
            slotProps={{ htmlInput: { 'aria-label': 'Find a conversation' } }}
          />
          {searchWarning ? (
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', px: 0.5, pt: 0.5 }}>
              {searchWarning}
            </Typography>
          ) : null}
          {searchCapped ? (
            /* CAPPED SAYS CAPPED. No page key, no button for the rest: the honest
               thing a capped list can offer is a narrower phrase. */
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', px: 0.5, pt: 0.5 }}>
              More matched than are shown — try a more specific phrase.
            </Typography>
          ) : null}
        </Box>
      ) : null}

      {conversations.length === 0 ? (
        <Typography variant="caption" sx={{ color: 'text.secondary', px: 1, py: 2 }}>
          {searching
            ? 'Nothing matched that phrase.'
            : 'Nothing asked on this site yet. What you ask is kept here, so you can come back to it.'}
        </Typography>
      ) : (
        <List dense disablePadding sx={{ overflowY: 'auto', minHeight: 0 }}>
          {groupRows(conversations).map((group) => (
            <React.Fragment key={group.label}>
              <Typography
                component="li"
                variant="caption"
                sx={(t) => ({
                  display: 'block',
                  px: 1,
                  pt: 1.25,
                  pb: 0.25,
                  color: 'text.secondary',
                  fontFamily: t.typography.fontFamilyMono,
                  fontSize: 11,
                  letterSpacing: '0.04em',
                  textTransform: 'uppercase',
                })}
              >
                {group.label}
              </Typography>
              {group.rows.map((row) => {
                const subtitle = subtitleOf(row);
                return (
                  <ListItemButton
                    key={row.id}
                    selected={row.id === activeId}
                    onClick={() => onSelect(row.id)}
                    sx={{
                      position: 'relative',
                      borderRadius: '8px',
                      alignItems: 'center',
                      py: 0.75,
                      // The actions belong to the row being considered, not to every
                      // row at once: they surface on hover and for the keyboard. A
                      // screen with no hover keeps them visible — a control that only
                      // a mouse can discover is not a control on a phone.
                      '& .ask-rail-actions': { opacity: 0, transition: 'opacity 150ms ease-out' },
                      '&:hover .ask-rail-actions, &:focus-within .ask-rail-actions': { opacity: 1 },
                      // Where there is no hover the actions never hide, so the
                      // title is given their width back as padding rather than
                      // running underneath them.
                      '@media (hover: none)': { pr: '68px', '& .ask-rail-actions': { opacity: 1 } },
                    }}
                  >
                    <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                      <Typography
                        variant="body2"
                        sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: row.id === activeId ? 600 : 400 }}
                      >
                        {row.title}
                      </Typography>
                      {/* One line, clamped: the point is to tell two rows apart
                          at a glance, not to reprint the answer in the rail. */}
                      {subtitle ? (
                        <Typography
                          variant="caption"
                          title={subtitle}
                          sx={{
                            display: 'block',
                            color: 'text.secondary',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {subtitle}
                        </Typography>
                      ) : null}
                    </Box>
                    {/* OUT OF THE ROW'S FLOW, so the title above is measured against
                        the whole column and not against whatever is left of it. */}
                    <Stack
                      direction="row"
                      className="ask-rail-actions"
                      sx={{
                        position: 'absolute',
                        right: 4,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        borderRadius: '8px',
                        bgcolor: 'background.paper',
                      }}
                    >
                      <Tooltip title="Rename">
                        <IconButton
                          size="small"
                          aria-label={`Rename ${row.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setRenaming(row);
                          }}
                        >
                          <DriveFileRenameOutlineOutlinedIcon fontSize="inherit" />
                        </IconButton>
                      </Tooltip>
                      {/* Archived, never deleted: the turns and what they cost stay
                          where the day's spending ledger can still see them. */}
                      <Tooltip title="Archive">
                        <IconButton
                          size="small"
                          aria-label={`Archive ${row.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onArchive(row);
                          }}
                        >
                          <ArchiveOutlinedIcon fontSize="inherit" />
                        </IconButton>
                      </Tooltip>
                    </Stack>
                  </ListItemButton>
                );
              })}
            </React.Fragment>
          ))}
        </List>
      )}
      {dialog}
    </Stack>
  );
}

AskRail.propTypes = {
  onSearch: PropTypes.func,
  searchCapped: PropTypes.bool,
  searchQuery: PropTypes.string,
  searchWarning: PropTypes.string,
  activeId: PropTypes.string,
  busy: PropTypes.bool,
  collapsible: PropTypes.bool,
  conversations: PropTypes.array.isRequired,
  onArchive: PropTypes.func.isRequired,
  onNew: PropTypes.func.isRequired,
  onRename: PropTypes.func.isRequired,
  onSelect: PropTypes.func.isRequired,
};
