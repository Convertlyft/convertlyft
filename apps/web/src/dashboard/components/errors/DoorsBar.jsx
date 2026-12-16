import * as React from 'react';
import { GITHUB_CONNECTOR } from '../../../../../../packages/db/src/features';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { failureOf } from '../../internals/errorsCopy';
import {
  DEEP_INTRO,
  DEEP_LABEL,
  DEEP_TITLE,
  DOORS_TITLE,
  DRAFT,
  DRAFTING,
  DRAFT_DONE,
  DRAFT_INTRO,
  DRAFT_NO_RIGHT,
  DRAFT_TITLE,
  HIDE_WRITE_UP,
  MCP_LABEL,
  MCP_TITLE,
  RENDERING_LABEL,
  SEE_WRITE_UP,
  WRITE_UP_SCRUBBED,
  deepLinkExpiry,
  draftDone,
  mcpIntro,
} from '../../internals/errorsDetailCopy';
import { MORE_WAYS_CAPTION, MORE_WAYS_TITLE, copyOnlyWhy } from '../../internals/errorsDetailWords';

// The ways out of the room for one error (Task 19; spec §11, §10). EVERY DOOR IS THE PAYLOAD'S: the
// route builds them with `doorsFor` (packages/db/src/error-doors.ts) and this file draws what it was
// handed — it never adds a door the kind does not get, so "when none can fix a kind, the room says so
// instead of offering a dead button" holds by construction. A 5xx carries the payload's own sentence
// and the app-maker copy alone; a set-aside issue has no doors and no card here — the page says it is
// set aside once, and its one action, "Bring it back", is in the header (error-detail redesign, change 13).
//
// The main action — copy the write-up, with Claude's `Copy ▾` (§10) — moved to the header so it is one
// press on the first screen (MainAction.jsx, change 1). This card holds the other ways to hand the same
// write-up over: "More ways to get it fixed" for the owner's own code; "Get it fixed" with the reason,
// where only a message can help (change 5). The draft door (Task 16) is drawn only when the
// route resolved it `ready` — a stack file really is in the repository — the page can ask for it
// (`onDraft`), and no drafted fix is already waiting (fix round 1: that one is shown, FixProposal.jsx,
// and a second press would draft and spend again). Pressing it spends and ends in a pull request, so it
// needs two more rights than the room: a seat without them is told which. `busy` — a held write whose
// undo toast is open — turns the actions off, so a second one cannot silently send the first.

/**
 * What a press of "Draft a fix" says, from POST /connect/errors/draft-fix's answer: the files and lines
 * it changed, or the route's own sentence for a refusal — the spending ceiling, a stack with nothing in
 * the repository, a patch the guard refused all say themselves. A 403 names the two rights; no answer at
 * all is the room's usual sentence. The change itself is then shown from the payload (FixProposal.jsx).
 */
export function draftOutcome(res) {
  if (res?.status === 200) {
    const b = res.body ?? {};
    const files = Array.isArray(b.files) ? b.files.filter((f) => typeof f === 'string') : null;
    return { said: files && files.length > 0 && Number.isInteger(b.changed_lines) ? draftDone(files, b.changed_lines) : DRAFT_DONE };
  }
  if (res?.status === 403) return { failed: DRAFT_NO_RIGHT };
  if (res?.status && res.status !== 401 && typeof res.body?.error === 'string') return { failed: res.body.error };
  return { failed: failureOf(res) };
}
const choicesOf = (door) => (door.door === 'copy' ? door.renderings : (door.links ?? []).map((l) => l.id)).join(' ');
const external = (url) => (/^https:\/\//.test(url) ? { target: '_blank', rel: 'noopener noreferrer' } : {});

function Group({ door, title, intro, children }) {
  return (
    <Box data-door={door.door} data-choices={choicesOf(door)} sx={{ borderTop: '1px dashed', borderColor: 'divider', pt: 1.5, mt: 1.5 }}>
      <Typography variant="subtitle2">{title}</Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
        {intro}
      </Typography>
      {children}
    </Box>
  );
}
Group.propTypes = { children: PropTypes.node, door: PropTypes.object.isRequired, intro: PropTypes.node, title: PropTypes.string };

function LinkRow({ links, labels }) {
  return (
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
      {links.map((l) => (
        <Button key={l.id} size="small" variant="outlined" component="a" href={l.url} data-link={l.id} {...external(l.url)}>
          {labels[l.id] ?? l.id}
        </Button>
      ))}
    </Stack>
  );
}
LinkRow.propTypes = { labels: PropTypes.object.isRequired, links: PropTypes.array.isRequired };

/** "See the write-up": what gets copied, readable before it is sent — with tabs only when there is a choice. */
function WriteUp({ renderings, keys }) {
  const [open, setOpen] = React.useState(false);
  const [which, setWhich] = React.useState(keys[0]);
  return (
    <Box sx={{ mt: 1.5 }}>
      <Button size="small" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? HIDE_WRITE_UP : SEE_WRITE_UP}
      </Button>
      {open && (
        <Box sx={{ mt: 1 }}>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mb: 1, display: keys.length > 1 ? 'flex' : 'none' }}>
            {keys.map((k) => (
              <Button key={k} size="small" variant={k === which ? 'contained' : 'outlined'} onClick={() => setWhich(k)} aria-pressed={k === which}>
                {RENDERING_LABEL[k] ?? k}
              </Button>
            ))}
          </Stack>
          <Box component="pre" tabIndex={0} sx={{ m: 0, p: 1.5, maxHeight: 280, overflow: 'auto', whiteSpace: 'pre-wrap', fontFamily: 'monospace', fontSize: 12, bgcolor: 'action.hover', borderRadius: 1 }}>
            {renderings?.[which] ?? ''}
          </Box>
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
            {WRITE_UP_SCRUBBED}
          </Typography>
        </Box>
      )}
    </Box>
  );
}
WriteUp.propTypes = { keys: PropTypes.array.isRequired, renderings: PropTypes.object };

function DraftDoor({ mayDraft, onDraft, draft, busy }) {
  return (
    <Box data-door="draft" data-choices="">
      {mayDraft ? (
        <Button variant="contained" size="small" onClick={onDraft} disabled={busy || Boolean(draft?.busy)}>
          {draft?.busy ? DRAFTING : DRAFT}
        </Button>
      ) : (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{DRAFT_NO_RIGHT}</Typography>
      )}
    </Box>
  );
}
DraftDoor.propTypes = { busy: PropTypes.bool, draft: PropTypes.object, mayDraft: PropTypes.bool, onDraft: PropTypes.func.isRequired };

/** Why the last press drafted nothing, or — until the payload carries the draft — what it drafted. */
function DraftResult({ draft, queued }) {
  const said = draft?.failed ?? (queued ? null : draft?.said);
  if (!said) return null;
  return (
    <Typography variant="body2" role="status" sx={{ mt: 1, fontWeight: draft.failed ? 400 : 600 }}>
      {said}
    </Typography>
  );
}
DraftResult.propTypes = { draft: PropTypes.object, queued: PropTypes.bool };

export default function DoorsBar({ detail, mayAct, mayDraft, busy = false, onDraft, draft, draftBlocked = false }) {
  const { issue } = detail;
  const doors = detail.doors ?? [];
  const byName = (name) => doors.find((d) => d.door === name);
  const copy = byName('copy');
  const draftDoor = byName('draft');
  const mcp = byName('mcp');
  const deep = byName('deeplinks');
  const queued = Boolean(detail.fixProposal);
  const showDraft = GITHUB_CONNECTOR && draftDoor?.state === 'ready' && typeof onDraft === 'function' && mayAct && !queued && !draftBlocked && !draft?.said;
  // Set aside: no doors and no card (§11). The page says so once, and the header holds "Bring it back".
  if (detail.action === 'bring_back' || !copy) return null;
  const more = Boolean(mcp || deep || showDraft);
  const why = copyOnlyWhy(issue);

  return (
    <Box component="section" data-section="doors">
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700 }}>{more ? MORE_WAYS_TITLE : DOORS_TITLE}</Typography>
      {more && <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{MORE_WAYS_CAPTION}</Typography>}
      {detail.note && (
        <Typography variant="body2" sx={{ fontWeight: 600, mt: 1 }} data-note="server">
          {detail.note}
        </Typography>
      )}
      {why && <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>{why}</Typography>}
      {showDraft && (
        <Box sx={{ mt: 1.5 }}>
          <DraftDoor mayDraft={mayDraft} onDraft={onDraft} draft={draft} busy={busy} />
        </Box>
      )}
      {showDraft && mayDraft && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
          {DRAFT_TITLE}: {DRAFT_INTRO}
        </Typography>
      )}
      {draft && <DraftResult draft={draft} queued={queued} />}
      {mcp && (
        <Group door={mcp} title={MCP_TITLE} intro={mcpIntro(issue.ref)}>
          <LinkRow links={mcp.links} labels={MCP_LABEL} />
        </Group>
      )}
      {deep && (
        <Group door={deep} title={DEEP_TITLE} intro={`${DEEP_INTRO} ${deepLinkExpiry(detail.briefLink)}`}>
          <LinkRow links={deep.links} labels={DEEP_LABEL} />
        </Group>
      )}
      {copy && <WriteUp renderings={detail.renderings} keys={copy.renderings} />}
    </Box>
  );
}

DoorsBar.propTypes = {
  busy: PropTypes.bool,
  detail: PropTypes.object.isRequired,
  draft: PropTypes.object,
  draftBlocked: PropTypes.bool,
  mayAct: PropTypes.bool,
  mayDraft: PropTypes.bool,
  onDraft: PropTypes.func,
};
