import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Typography from '@mui/material/Typography';

import { SEVERITIES, tinted } from '../internals/severity';
import { todoTitle } from '../internals/todoView';

/**
 * "Add a to-do", in its three states: the button, "Added to What to do" once
 * it is saved, and "Could not save. Try again." when the write failed. Shared
 * by the panel's item and the opened page's footer, so one click turns both:
 * `tracked` is read off the same list of items added (CVL-388 S9-3).
 */
export function TaskControl({ item, tracked, ws = null, onAdd = null, outlined = false }) {
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  if (tracked) {
    return (
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', whiteSpace: 'nowrap', textAlign: 'center', px: 1, py: { xs: 1, sm: 0.5 } }}>
        Added to What to do
      </Typography>
    );
  }
  if (!onAdd || !ws) return null;
  const add = async () => {
    setBusy(true);
    setFailed(false);
    const ok = await onAdd(item);
    if (!ok) setFailed(true);
    setBusy(false);
  };
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: { xs: 'stretch', sm: 'flex-end' }, gap: 0.25 }}>
      <Button
        size="small"
        variant={outlined ? 'outlined' : 'text'}
        disabled={busy}
        onClick={add}
        sx={{ whiteSpace: 'nowrap', minHeight: { xs: 48, sm: 0 }, ...(outlined ? {} : { color: 'text.primary' }) }}
      >
        {busy ? 'Saving…' : 'Add a to-do'}
      </Button>
      {failed && (
        <Typography variant="caption" role="status" sx={{ color: 'error.main', whiteSpace: 'nowrap', textAlign: 'center' }}>
          Could not save. Try again.
        </Typography>
      )}
    </Box>
  );
}

TaskControl.propTypes = {
  item: PropTypes.object.isRequired,
  onAdd: PropTypes.func,
  outlined: PropTypes.bool,
  tracked: PropTypes.bool,
  ws: PropTypes.string,
};

/**
 * Site health's permanent "what to fix first" card (errors-room-2026-09-25.md
 * §13.2, Q16, Q17) — Wix ships the equivalent as a fixture with an honest
 * empty state, not a score. Since the redesign (app audit 2026-09-30) it opens
 * with the page's one verdict (`verdict`), and each item reads: chip, a bold
 * line, the sentence, and on the page item "See the poor loads".
 *
 * `items` is `actionsFor('health', …)`. This component computes nothing of its
 * own about what needs fixing; it only renders what it is given. "Add a to-do"
 * puts the item's sentence in What to do (CVL-388 S9-3: the Tasks board folded
 * in there); `added` is the ids this visit added and the titles already in What to do (S9-4), so an item reads as added.
 */
export default function WhatToFixPanel({ items, added = [], ws, onAdd, verdict = null, onSee = null }) {
  const PX = { xs: 2, sm: 2.5 };
  return (
    <Card variant="outlined" sx={{ p: 0, gap: 0 }}>
      <Box sx={{ px: PX, pt: 2, pb: verdict || !items.length ? 0 : 1.5 }}>
        <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 600 }}>
          What to fix first
        </Typography>
      </Box>
      {verdict && <Box sx={{ px: PX, pt: 1, pb: 2 }}>{verdict}</Box>}
      {!verdict && items.length === 0 && (
        <Typography variant="body2" sx={{ color: 'text.secondary', px: PX, pt: 0.5, pb: 2 }}>
          Nothing to flag from this range yet.
        </Typography>
      )}
      {items.length > 0 && (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, borderTop: 1, borderColor: 'divider' }}>
          {items.map((item) => {
            const sev = SEVERITIES[item.severity] ?? SEVERITIES.info;
            const bold = [item.lead, item.title].filter(Boolean).join(' ');
            return (
              <Box
                component="li"
                key={item.id}
                sx={{
                  display: 'grid',
                  gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'auto minmax(0, 1fr) auto' },
                  gap: { xs: 0.75, sm: 1.5 },
                  alignItems: 'start',
                  pl: PX,
                  pr: { xs: 2, sm: 1.5 },
                  py: { xs: 1.5, sm: 1.75 },
                  '& + li': { borderTop: 1, borderColor: 'divider' },
                }}
              >
                <Chip size="small" label={sev.label} sx={{ ...tinted(item.severity), justifySelf: 'start', minWidth: 52 }} />
                <Box sx={{ minWidth: 0 }}>
                  {bold && <Typography variant="body2" sx={{ fontWeight: 600 }}>{bold}</Typography>}
                  <Typography variant="body2">{item.body ?? item.text}</Typography>
                  {item.page && onSee && (
                    <Button size="small" onClick={() => onSee(item)} sx={{ mt: 0.5, ml: -1, color: 'text.primary', minHeight: { xs: 44, sm: 0 } }}>
                      See the poor loads
                    </Button>
                  )}
                </Box>
                {item.severity !== 'win' && (
                  <TaskControl
                    item={item}
                    tracked={added.includes(item.id) || added.includes(todoTitle(item.text))}
                    ws={ws}
                    onAdd={onAdd}
                    outlined={Boolean(item.page)}
                  />
                )}
              </Box>
            );
          })}
        </Box>
      )}
    </Card>
  );
}

WhatToFixPanel.propTypes = {
  added: PropTypes.arrayOf(PropTypes.string),
  items: PropTypes.array.isRequired,
  onAdd: PropTypes.func,
  onSee: PropTypes.func,
  verdict: PropTypes.node,
  ws: PropTypes.string,
};
