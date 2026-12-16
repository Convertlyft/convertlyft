import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import {
  APPLY, DISMISS, NO_RIGHT_TO_APPLY, SHOW_ME, SUGGESTIONS_TITLE, applyFor, dismissFor, setFailure, showMeFor, suggestedSentence,
  suggestionMeta, suggestionsCaption,
} from '../../internals/pageTypesCopy';
import { suggestionKey } from '../../internals/pageTypesSuggestions';

const ApplySimilarDialog = React.lazy(() => import('./ApplySimilarDialog'));

/**
 * SUGGESTED FOLDERS (PT10; owner ruling F-Q12, the QuickBooks "(Suggested)" list with Monarch's
 * preview and Shopify's "N · % of base"). Below the Needs you lane, above the type cards; gone when
 * there is nothing to suggest. Each row is offered to the owner as a sentence, with its pages and its
 * share of page views (the denominator and window said once, under the title):
 *
 *   Show me   PT9's preview (ApplySimilarDialog, its own chunk), with "Also new pages like these";
 *   Apply     the same, at once, with also-new-pages on (Show me's default); Undo on the toast;
 *   Dismiss   asks nothing; the room holds it for the toast's life, so Undo means it was never sent.
 *
 * A seat without the Tasks right sees the suggestions and one sentence, never a button (the Errors
 * room's convention). When a row leaves, focus moves to the row in its place, else the one above;
 * when the last leaves, `onEmptied` places it.
 */
export default function SuggestedRules({ ws, suggestions, mayAct, rightsKnown = true, onApplied, onDismiss, onEmptied }) {
  const [open, setOpen] = React.useState(null); // the suggestion whose Show me is open
  const [busy, setBusy] = React.useState(null);
  const [failed, setFailed] = React.useState(null); // { key, message }
  const listRef = React.useRef(null);
  const pending = React.useRef(null);
  const n = suggestions.length;

  React.useEffect(() => {
    if (pending.current == null) return;
    const at = pending.current;
    pending.current = null;
    const items = listRef.current ? [...listRef.current.querySelectorAll(':scope > li')] : [];
    const button = items[Math.min(at, items.length - 1)]?.querySelector('button');
    if (button) button.focus();
    else onEmptied?.();
  }, [n, onEmptied]);

  const leaving = (s) => { pending.current = suggestions.findIndex((x) => suggestionKey(x) === suggestionKey(s)); };
  const done = (s, r) => { leaving(s); onApplied({ ...r, suggest: s }); };

  const apply = async (s) => {
    const key = suggestionKey(s);
    setBusy(key);
    setFailed(null);
    const res = await connectCall('/connect/page-types/rules', {
      method: 'POST',
      body: { ws, kind: s.kind, pattern: s.pattern, type: s.type, include_future: true, example: null },
    });
    setBusy(null);
    if (res.status !== 200 || !res.body?.batch_id) { setFailed({ key, message: setFailure(res) }); return; }
    done(s, { batchId: res.body.batch_id, changed: res.body.changed ?? [], changes: res.body.changes ?? [] });
  };

  if (n === 0) return null;
  const actable = mayAct && rightsKnown;
  return (
    <Box component="section" data-suggestions aria-labelledby="pt-suggestions-title" sx={{ mt: 3 }}>
      <Typography id="pt-suggestions-title" component="h3" variant="subtitle1" sx={{ fontWeight: 700 }}>{SUGGESTIONS_TITLE}</Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: '76ch' }}>
        {suggestionsCaption(suggestions)}
        {rightsKnown && !mayAct ? ` ${NO_RIGHT_TO_APPLY}` : ''}
      </Typography>
      <Box component="ul" ref={listRef} sx={{ p: 0, m: 0, mt: 1.5 }}>
        {suggestions.map((s) => {
          const key = suggestionKey(s);
          // While its Apply is sent, the whole row waits.
          return (
            <Box
              component="li"
              key={key}
              data-suggestion={s.pattern}
              sx={{
                listStyle: 'none', py: 1.5, borderTop: '1px solid', borderColor: 'divider',
                display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 1,
              }}
            >
              <Box sx={{ flex: '1 1 280px', minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{suggestedSentence(s)}</Typography>
                <Typography variant="caption" component="p" data-evidence="measured" sx={{ color: 'text.secondary', m: 0 }}>
                  {suggestionMeta(s)}
                </Typography>
                {failed?.key === key && (
                  <Typography role="alert" variant="body2" sx={{ color: 'error.main', mt: 0.5 }}>{failed.message}</Typography>
                )}
              </Box>
              {actable && (
                <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
                  <Button size="small" aria-label={showMeFor(s)} disabled={busy === key} onClick={() => setOpen(s)} sx={{ minHeight: { xs: 44, sm: 30 } }}>
                    {SHOW_ME}
                  </Button>
                  {/* Outlined, as every action in the room: the theme's filled button loses contrast when focused on dark. */}
                  <Button
                    size="small"
                    variant="outlined"
                    aria-label={applyFor(s)}
                    disabled={busy === key}
                    onClick={() => apply(s)}
                    sx={{ minHeight: { xs: 44, sm: 30 } }}
                  >
                    {APPLY}
                  </Button>
                  <Button
                    size="small"
                    color="inherit"
                    aria-label={dismissFor(s)}
                    disabled={busy === key}
                    onClick={(e) => { leaving(s); onDismiss(s, { keyboard: e.detail === 0 }); }}
                    sx={{ minHeight: { xs: 44, sm: 30 }, color: 'text.secondary' }}
                  >
                    {DISMISS}
                  </Button>
                </Stack>
              )}
            </Box>
          );
        })}
      </Box>
      {open && (
        <React.Suspense fallback={null}>
          <ApplySimilarDialog
            ws={ws}
            suggest={{ ...open, example: null }}
            onClose={() => setOpen(null)}
            onApplied={(r) => { const s = open; setOpen(null); done(s, r); }}
          />
        </React.Suspense>
      )}
    </Box>
  );
}

SuggestedRules.propTypes = {
  mayAct: PropTypes.bool,
  onApplied: PropTypes.func.isRequired,
  onDismiss: PropTypes.func.isRequired,
  onEmptied: PropTypes.func,
  rightsKnown: PropTypes.bool,
  suggestions: PropTypes.array.isRequired,
  ws: PropTypes.string.isRequired,
};
