import * as React from 'react';
import { memo } from 'react';
import PropTypes from 'prop-types';
import Autocomplete from '@mui/material/Autocomplete';
import Chip from '@mui/material/Chip';
import InputAdornment from '@mui/material/InputAdornment';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import { useLiveJson } from '../internals/useLiveJson';
import { NAV_PAGES } from './MenuContent';
import { ROOMS, TODO_WORDS } from '../../../../../packages/db/src/owner-words';

// L9: the shortcut sheet's event (internals/keyboard.js OPEN_SHEET_EVENT; a test holds them equal).
// A literal, not an import: importing keyboard.js here would pull the whole key handler into the
// dashboard's entry chunk, which KeyboardLayer loads on demand.
const OPEN_SHEET_EVENT = 'cvl:keyboard-shortcuts';

// Ctrl+K command palette: pages, quick actions. All local state —
// selecting navigates, opens a ticket drawer, or starts a new ticket.
//
// The Pages group is NAV_PAGES, the sidebar's own list. This file used to keep
// a second hardcoded copy of it, and the copy had fallen three pages behind:
// What to do, SEO and Connections could be clicked in the sidebar and could not
// be found by searching for them at all.

// Ranking is a tie-breaking cascade, not one blended score — a coarse tier
// decides, and the finer signals only order things inside it. That shape is
// Algolia's documented ranking criteria (typo, geo, words, filters, proximity,
// attribute, exact, custom), where "a criterion is only used if there is a tie
// between all the previous criteria":
// [removed when published: a note that named a real site or a private business detail]
//
// Both of the obvious palettes were read for the alternative. kbar adds an
// action's own priority to a Fuse.js match score and sorts on the sum —
// `priority: action.priority + score`:
// https://github.com/timc1/kbar/blob/main/src/useMatches.tsx
// cmdk vendors a pure subsequence scorer (SCORE_CONTINUE_MATCH,
// SCORE_SPACE_WORD_JUMP, PENALTY_SKIPPED, PENALTY_CASE_MISMATCH and friends)
// with no tiers at all:
// https://github.com/pacocoursey/cmdk/blob/main/cmdk/src/command-score.ts
//
// Borrowed, not installed — no dependency was added for this, and neither of
// those two fits as it stands. A single blended float is right for twenty
// commands and wrong here: this palette also carries tickets, tracked pages,
// errors and sessions, so a three-letter query would match most of the list and
// the order would be a number nobody can explain. Tiers cost typo tolerance
// instead — "stetings" finds nothing, which Fuse.js or cmdk would forgive — and
// that is the trade taken. `at` is the distance-from-start signal cmdk declares
// as PENALTY_DISTANCE_FROM_START and never applies; it is what puts
// /api/settings above "Reset password" for "set".
const TIER = { exact: 5, prefix: 4, word: 3, substring: 2, subsequence: 1 };
const WORD_BREAK = /[\s\-_/.:?&=]+/;
// Under three characters a subsequence match is noise rather than a result.
const MIN_SUBSEQUENCE = 3;

function match(label, q) {
  const l = String(label ?? '').toLowerCase();
  if (l === q) return { tier: TIER.exact, at: 0 };
  if (l.startsWith(q)) return { tier: TIER.prefix, at: 0 };
  let cursor = 0;
  for (const word of l.split(WORD_BREAK)) {
    const at = l.indexOf(word, cursor);
    if (word && word.startsWith(q)) return { tier: TIER.word, at };
    cursor = at + word.length;
  }
  const at = l.indexOf(q);
  if (at >= 0) return { tier: TIER.substring, at };
  if (q.length < MIN_SUBSEQUENCE) return null;
  let taken = 0;
  let first = -1;
  for (let i = 0; i < l.length && taken < q.length; i += 1) {
    if (l[i] === q[taken]) {
      if (taken === 0) first = i;
      taken += 1;
    }
  }
  return taken === q.length ? { tier: TIER.subsequence, at: first } : null;
}

// Pages and Actions are the app's own nav — small, bounded, never trimmed. The
// data groups are whatever the workspace happens to have, so they are capped,
// and the group header says what was cut instead of the list ending in silence.
const GROUP_ORDER = ['Pages', 'Actions', 'Tickets', 'Tracked pages', 'Errors', ROOMS.sessions.menu];
const CAPPED_GROUPS = new Set(['Tickets', 'Tracked pages', 'Errors', ROOMS.sessions.menu]);
const GROUP_CAP = 8;

export function rankPalette(options, query) {
  const q = String(query ?? '').trim().toLowerCase();
  const buckets = new Map();
  (options ?? []).forEach((option, i) => {
    const scored = q ? match(option.label, q) : { tier: 0, at: 0 };
    if (!scored) return;
    if (!buckets.has(option.group)) buckets.set(option.group, []);
    buckets.get(option.group).push({ option, i, ...scored });
  });

  const best = (group) => Math.max(...buckets.get(group).map((r) => r.tier));
  const order = [...buckets.keys()].sort(
    (a, b) => best(b) - best(a) || GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b),
  );

  const visible = [];
  const notes = {};
  for (const group of order) {
    // Nothing typed yet is a browse, not a search: the palette is showing the
    // nav in the order the sidebar puts it in, so leave it alone.
    const rows = buckets.get(group).sort((a, b) =>
      q
        ? b.tier - a.tier ||
          a.at - b.at ||
          String(a.option.label).length - String(b.option.label).length ||
          a.i - b.i
        : a.i - b.i,
    );
    const cap = CAPPED_GROUPS.has(group) ? GROUP_CAP : rows.length;
    if (rows.length > cap) notes[group] = `showing ${cap} of ${rows.length}`;
    for (const row of rows.slice(0, cap)) visible.push(row.option);
  }
  return { visible, notes };
}

// The Sessions group is searched on the server as you type: 3+ characters,
// after a pause, matching a visit id or a piece of its entry page
// (/session-search, sessions-sql.mjs). Opening the palette used to read the
// newest 200 visits of all time and search only those — on a busy site, the
// last few minutes.
const SESSION_SEARCH_MIN = 3;
export function sessionSearchUrl(ws, query) {
  const q = String(query ?? '').trim();
  if (!ws || q.length < SESSION_SEARCH_MIN) return null;
  return `/session-search?${new URLSearchParams({ ws, q })}`;
}

function Search({ onNavigate, ws, pages }) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  // Data groups load lazily, on the palette's first open.
  const [armed, setArmed] = React.useState(false);
  const inputRef = React.useRef(null);
  // Held in a ref so a parent that rebuilds this callback on every render
  // cannot invalidate the memo below — which would rebuild every option on
  // every keystroke, the thing the memo is there to stop.
  const navigate = React.useRef(onNavigate);
  navigate.current = onNavigate;

  const { data: errData } = useLiveJson(armed && ws ? `/errors?ws=${ws}` : null);
  const [typed, setTyped] = React.useState('');
  React.useEffect(() => {
    const t = setTimeout(() => setTyped(query), 300);
    return () => clearTimeout(t);
  }, [query]);
  const sessUrl = sessionSearchUrl(ws, typed);
  const { data: sessData } = useLiveJson(sessUrl);
  // useLiveJson keeps its last answer when the url goes away; a cleared query shows none.
  const sessRows = React.useMemo(() => (sessUrl ? (sessData?.sessions ?? []) : []), [sessUrl, sessData]);

  React.useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const options = React.useMemo(
    () => [
      ...NAV_PAGES.map((p) => ({
        group: 'Pages',
        label: p.label,
        run: () => navigate.current(p.page),
      })),
      // CVL-388 S9-3: the board folded into What to do — an owner's own to-do is added there (?add=1).
      { group: 'Actions', label: TODO_WORDS.addTodo, run: () => navigate.current('insights', { add: '1' }) },
      // L9: the shortcut sheet, reachable even when single-key shortcuts are turned off (WCAG 2.1.4).
      { group: 'Actions', label: 'Keyboard shortcuts', run: () => window.dispatchEvent(new Event(OPEN_SHEET_EVENT)) },
      ...(pages ?? []).map((p) => ({
        group: 'Tracked pages',
        label: p.path,
        sub: p.visitors != null ? `${p.visitors} visitors` : undefined,
        run: () => navigate.current('heatmaps', { path: p.path }),
      })),
      ...(errData?.issues ?? []).map((i) => ({
        group: 'Errors',
        label: i.title,
        sub: i.culprit ?? undefined,
        run: () => navigate.current('errors'),
      })),
      // The whole id is in the label, so a typed id prefix still ranks it.
      ...sessRows.map((s) => ({
        group: ROOMS.sessions.menu,
        label: `${s.entryPath ?? '/'} · ${s.id}`,
        sub: `${s.startedAt ?? ''} · ${s.device ?? ''}`,
        run: () => navigate.current('sessions', { session: s.id }),
      })),
    ],
    [pages, errData, sessRows],
  );

  const { visible, notes } = React.useMemo(() => rankPalette(options, query), [options, query]);

  return (
    <Autocomplete
      size="small"
      sx={{ width: { xs: '100%', md: '28ch' } }}
      open={open}
      onOpen={() => {
        setOpen(true);
        setArmed(true);
      }}
      onClose={() => setOpen(false)}
      options={visible}
      // Ranked above, so MUI's own substring filter is switched off rather than
      // run again on top of it.
      filterOptions={(x) => x}
      inputValue={query}
      onInputChange={(event, value) => setQuery(value)}
      groupBy={(o) => (notes[o.group] ? `${o.group} · ${notes[o.group]}` : o.group)}
      getOptionLabel={(o) => o.label}
      value={null}
      blurOnSelect
      autoHighlight
      forcePopupIcon={false}
      onChange={(e, o) => {
        if (o) o.run();
      }}
      renderOption={(props, o) => {
        const { key, ...rest } = props;
        return (
          <li key={key} {...rest}>
            <Stack sx={{ minWidth: 0 }}>
              <Typography variant="body2" noWrap>
                {o.label}
              </Typography>
              {o.sub && (
                <Typography variant="caption" sx={{ color: 'text.secondary' }} noWrap>
                  {o.sub}
                </Typography>
              )}
            </Stack>
          </li>
        );
      }}
      renderInput={({ slotProps, ...rest }) => (
        <TextField
          {...rest}
          inputRef={inputRef}
          placeholder="Search…"
          slotProps={{
            ...slotProps,
            input: {
              ...slotProps.input,
              startAdornment: (
                <InputAdornment position="start" sx={{ color: 'text.primary' }}>
                  <SearchRoundedIcon fontSize="small" />
                </InputAdornment>
              ),
              endAdornment: (
                <Chip size="small" label="Ctrl+K" sx={{ mr: 0.5, display: { xs: 'none', md: 'flex' } }} />
              ),
            },
            htmlInput: { ...slotProps.htmlInput, 'aria-label': 'search' },
          }}
        />
      )}
    />
  );
}

Search.propTypes = {
  onNavigate: PropTypes.func.isRequired,
  pages: PropTypes.array,
  ws: PropTypes.string,
};

// L10: a room switch leaves this alone — its props are stable (memoised data, useCallback handlers).
export default memo(Search);
