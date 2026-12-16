import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import AskMemory from './AskMemory';
import AskFeed from './AskFeed';
import AskPins from './AskPins';
import { ProjectDialog } from './AskDialogs';
import { RIGHT_ZONE, emptyLine, jumpBackIn } from '../../internals/askHome';
import { feedShows, projectChips, threadsIn } from '../../internals/askProjects';
import Chip from '@mui/material/Chip';

// ASK HOME'S SLOTS (D8a) — the feed, "Jump back in", Pinned, and what Ask
// knows about this site.
//
// EVERY SLOT IS HERE AND EMPTY. S6 fills the feed, S8 the pins and S10 "Jump
// back in"; until then each shows the sentence the PRD wrote for it. That is
// deliberate rather than provisional: an empty list is never shown as a list,
// because a feed with nothing in it reads as "nothing changed" — a claim
// nobody made — and a zero in it would be a figure nobody measured.
//
// The lines themselves live in `internals/askHome.js`, next to the layout
// rule, so the copy an owner reads can be asserted without a DOM.

/** One slot: its title, and either its contents or the line that stands in for
 *  them. `count` rides in the title the way the mockup has it. */
function Slot({ title, count, line, children }) {
  return (
    <Box sx={{ mt: 3 }}>
      <Typography
        variant="caption"
        sx={{ display: 'block', color: 'text.secondary', letterSpacing: '0.06em', textTransform: 'uppercase', mb: 0.75 }}
      >
        {count > 0 ? `${title} · ${count}` : title}
      </Typography>
      {children ?? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {line}
        </Typography>
      )}
    </Box>
  );
}

Slot.propTypes = {
  children: PropTypes.node,
  count: PropTypes.number,
  line: PropTypes.string,
  title: PropTypes.string.isRequired,
};

/** The left zone's slots, under the composer: what changed, and what to go
 *  back to. */
export function AskHomeLeft({ hasEvents, feed, threads, projects, onOpenThread, onAsk, onDismiss, onApprove, onDraft, onRetry }) {
  const cards = feed?.cards ?? [];
  const open = projects?.open ?? null;
  const openProject = (projects?.rows ?? []).find((p) => p.id === open) ?? null;
  const [naming, setNaming] = React.useState(false);
  return (
    <>
      {/* D15 — "All · ‹project› · + New project". All is the site itself. */}
      <Stack direction="row" sx={{ gap: 0.75, flexWrap: 'wrap', mt: 2 }}>
        {projectChips(projects?.rows).map((chip) => (
          <Chip
            key={chip.id ?? chip.label}
            size="small"
            label={chip.label}
            variant={chip.id === open ? 'filled' : 'outlined'}
            onClick={() => {
              if (chip.id === 'new') setNaming(true);
              else projects?.select?.(chip.id);
            }}
          />
        ))}
      </Stack>
      {/* The chip used to call `projects.createPrompt`, which nothing ever
          defined, so pressing it did nothing at all. The name is asked for
          here and saved through the shell's own `create`. */}
      <ProjectDialog open={naming} onClose={() => setNaming(false)} onSubmit={projects?.create} />
      {/* D15 — THE PROJECT'S OWN HEAD. Its title and, when it has one, its
          description: a project page has to say which project it is, and a
          description nobody wrote is not shown as an empty line. */}
      {openProject ? (
        <Box sx={{ mt: 2 }}>
          <Typography component="h2" variant="h6" sx={{ fontWeight: 600 }}>
            {openProject.name}
          </Typography>
          {openProject.description ? (
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.25 }}>
              {openProject.description}
            </Typography>
          ) : null}
        </Box>
      ) : null}
      {/* THE FEED SHOWS ONLY UNDER ALL. The signals behind a card are
          site-wide, so showing them inside every project would imply a split
          that does not exist. */}
      {feedShows(open) ? (
      <Slot title="Since you were last here" count={cards.length}>
        <AskFeed
          cards={cards}
          failed={Boolean(feed?.failed)}
          hasEvents={hasEvents}
          lastVisit={feed?.lastVisit ?? undefined}
          onAsk={onAsk}
          onDismiss={onDismiss}
          onApprove={onApprove}
          onDraft={onDraft}
          onRetry={onRetry}
        />
      </Slot>
      ) : null}
      <Slot title="Jump back in" line={emptyLine('threads')}>
        {threadsIn(threads, open).length ? (
          <Stack sx={{ gap: 0.25 }}>
            {jumpBackIn(threadsIn(threads, open)).map((t) => (
              <Typography
                key={t.id}
                component="button"
                type="button"
                onClick={() => onOpenThread?.(t.id)}
                sx={{
                  font: 'inherit',
                  fontSize: 14,
                  textAlign: 'left',
                  bgcolor: 'transparent',
                  border: 'none',
                  p: 0,
                  cursor: 'pointer',
                  color: 'text.primary',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  '&:hover': { textDecoration: 'underline' },
                }}
              >
                {t.title}
              </Typography>
            ))}
          </Stack>
        ) : null}
      </Slot>
    </>
  );
}

AskHomeLeft.propTypes = {
  feed: PropTypes.object,
  projects: PropTypes.object,
  onOpenThread: PropTypes.func,
  threads: PropTypes.array,
  hasEvents: PropTypes.bool,
  onApprove: PropTypes.func.isRequired,
  onAsk: PropTypes.func.isRequired,
  onDismiss: PropTypes.func.isRequired,
  onRetry: PropTypes.func,
};

/**
 * The right zone (380px), starting level with the headline: Pinned, and what
 * Ask knows about this site.
 *
 * "What Ask knows" is the panel that used to stand beside every CONVERSATION
 * (F8, D12). It belongs here, on the home screen, where what the assistant
 * already knows is most useful — before a question is asked, not beside the
 * answer to one.
 */
export function AskHomeRight({ memory, memoryFailed, onForget, pins }) {
  const rows = pins?.rows ?? [];
  return (
    <Stack sx={{ width: { xs: '100%', md: RIGHT_ZONE }, flexShrink: 0 }}>
      <Slot title="Pinned" count={rows.length}>
        <AskPins
          pins={rows}
          onOpen={(pin) => pins?.open(pin)}
          onRefresh={(pin) => pins?.refresh(pin)}
          onUnpin={(pin) => pins?.unpin(pin)}
        />
      </Slot>
      <Box sx={{ mt: 3 }}>
        <AskMemory notes={memory} failed={memoryFailed} onForget={onForget} compact />
      </Box>
    </Stack>
  );
}

AskHomeRight.propTypes = {
  memory: PropTypes.array,
  pins: PropTypes.object,
  memoryFailed: PropTypes.bool,
  onForget: PropTypes.func,
};
