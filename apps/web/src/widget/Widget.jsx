import * as React from 'react';
import PropTypes from 'prop-types';
import { createRoot } from 'react-dom/client';
import { AssistantRuntimeProvider, ThreadPrimitive } from '@assistant-ui/react';
import CssBaseline from '@mui/material/CssBaseline';
import Box from '@mui/material/Box';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import AppTheme from '../shared-theme/AppTheme';
import { ensureSession } from '../dashboard/internals/auth';
import { askEnabled } from '../dashboard/internals/askSwitch';
import useAskRuntime from '../dashboard/internals/askRuntime';
import { browserTimeZone } from '../dashboard/internals/askEntry';
import { AskContext, AskLinkContext } from '../dashboard/components/ask/AskContext';
import AskComposer from '../dashboard/components/ask/AskComposer';
import AskRail from '../dashboard/components/ask/AskRail';
import AskThread from '../dashboard/components/ask/AskThread';
import { disabledLine } from '../dashboard/components/AskGrid';
import GuideChat from './GuideChat';

// THE CHAT WIDGET — the second Vite entry (DESIGN v2 D10), loaded in an
// iframe by `Home Page/site/chat/loader.js` on every marketing page.
//
// Signed in, it is the same assistant the dashboard runs: same runtime, same
// threads, same answers, on the workspace the URL names or the busiest one.
// Not signed in, it is the guide lane (GuideChat): what Convertlyft is, how it
// works, what it costs — rate-limited by network, nothing stored.
//
// It never loads the dashboard shell or the sign-in gate: this is a small
// page inside somebody else's page, not the app. Light scheme only, because the site
// around it is light and the dashboard's remembered mode must not leak in.
//
// CLOSE is a postMessage to the loader — `{type:'cvl-chat', action:'close'}`
// — sent to the page's own origin and nowhere else. The loader checks the
// origin and the source window on its side.

const CLOSE_MESSAGE = { type: 'cvl-chat', action: 'close' };
const NARROW = 640;

function closeWidget() {
  if (window.parent && window.parent !== window) {
    window.parent.postMessage(CLOSE_MESSAGE, window.location.origin);
  }
}

/** The workspace the URL names, when it is one of the caller's; else the first. */
function pickWorkspace(roster) {
  const wanted = new URLSearchParams(window.location.search).get('ws');
  const hit = wanted ? roster.find((w) => w.id === wanted) : null;
  return hit ?? roster[0] ?? null;
}

/**
 * THE VISUAL VIEWPORT. On iOS the keyboard shrinks `window.visualViewport`
 * but not the layout viewport, so a composer pinned to the bottom of the
 * page ends up under the keys. The widget's frame is sized from the visual
 * viewport instead — height and offsetTop — so it stays in view.
 */
function useVisualViewport() {
  const read = () => {
    const vv = window.visualViewport;
    return vv ? { height: vv.height, top: vv.offsetTop } : { height: window.innerHeight, top: 0 };
  };
  const [box, setBox] = React.useState(read);
  React.useEffect(() => {
    const vv = window.visualViewport;
    const onChange = () => setBox(read());
    (vv ?? window).addEventListener('resize', onChange);
    vv?.addEventListener('scroll', onChange);
    return () => {
      (vv ?? window).removeEventListener('resize', onChange);
      vv?.removeEventListener('scroll', onChange);
    };
  }, []);
  return box;
}

function Header({ title, onNew, onHistory, appHref, children }) {
  return (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, px: 1.5, py: 1, borderBottom: '1px solid', borderColor: 'divider', flexShrink: 0 }}>
      <Typography variant="subtitle2" sx={{ fontWeight: 600, flexGrow: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {title}
      </Typography>
      {children}
      {onNew ? (
        <Tooltip title="New conversation">
          <IconButton size="small" aria-label="New conversation" onClick={onNew}>
            <AddRoundedIcon sx={{ fontSize: 18 }} />
          </IconButton>
        </Tooltip>
      ) : null}
      {onHistory ? (
        <Tooltip title="History">
          <IconButton size="small" aria-label="Show history" onClick={onHistory}>
            <HistoryRoundedIcon sx={{ fontSize: 18 }} />
          </IconButton>
        </Tooltip>
      ) : null}
      <Tooltip title="Open in app">
        <IconButton size="small" aria-label="Open in app" component="a" href={appHref} target="_top">
          <OpenInNewRoundedIcon sx={{ fontSize: 18 }} />
        </IconButton>
      </Tooltip>
      <Tooltip title="Close">
        <IconButton size="small" aria-label="Close the chat" onClick={closeWidget}>
          <CloseRoundedIcon sx={{ fontSize: 18 }} />
        </IconButton>
      </Tooltip>
    </Stack>
  );
}

Header.propTypes = {
  appHref: PropTypes.string.isRequired,
  children: PropTypes.node,
  onHistory: PropTypes.func,
  onNew: PropTypes.func,
  title: PropTypes.string.isRequired,
};

/** The owner's assistant, on one workspace. */
function OwnerChat({ workspace }) {
  // 'widget' is not on the server's page allowlist (ask-context.ts
  // CONTEXT_PAGES), so the context names the home page.
  // R1 — the pane formats dates too, so it sends the owner's zone as well.
  const context = React.useMemo(() => {
    const zone = browserTimeZone();
    return zone ? { page: 'home', timeZone: zone } : { page: 'home' };
  }, []);
  // The widget IS a pane — a floating chat beside a page, not the Ask page —
  // so its turns carry that door's label (D13a).
  const ask = useAskRuntime(workspace.id, null, context, 'pane');
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [docked, setDocked] = React.useState(false);
  const disabled = ask.serviceDown || Boolean(ask.denied);
  const composerProps = {
    busy: ask.busy,
    disabled,
    disabledReason: disabledLine(ask),
    stopLine: ask.meta.stopLine,
    suggestions: ask.suggestions,
    onSuggest: (text, surface) => ask.send(text, surface),
    siteName: workspace.name,
  };
  const links = React.useMemo(() => ({ hrefFor: (hash) => `/app/${hash}`, target: '_top' }), []);

  // On a phone the composer docks to the top while it has focus, with a
  // back control, so the keyboard never covers what is being typed.
  const onFocusCapture = (e) => {
    if (window.innerWidth < NARROW && e.target?.tagName === 'TEXTAREA') setDocked(true);
  };

  return (
    <AssistantRuntimeProvider runtime={ask.runtime}>
      <AskContext.Provider value={ask}>
        <AskLinkContext.Provider value={links}>
          <Header
            title={workspace.name}
            onNew={ask.newThread}
            onHistory={() => setHistoryOpen(true)}
            appHref={`/app/#/ask?ws=${encodeURIComponent(workspace.id)}`}
          />
          <Drawer anchor="left" open={historyOpen} onClose={() => setHistoryOpen(false)} slotProps={{ paper: { sx: { width: 300, p: 1.5 } } }}>
            <AskRail
              collapsible={false}
              conversations={ask.conversations}
              activeId={ask.activeId}
              busy={ask.busy}
              onSelect={(id) => {
                ask.openThread(id);
                setHistoryOpen(false);
              }}
              onNew={() => {
                ask.newThread();
                setHistoryOpen(false);
              }}
              onRename={ask.rename}
              onArchive={ask.archive}
            />
          </Drawer>
          <Box onFocusCapture={onFocusCapture} sx={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: docked ? 'column-reverse' : 'column', px: 1.5, pb: 1 }}>
            <AskThread siteName={workspace.name} compact hint={ask.meta.coverage} composer={docked ? null : <AskComposer {...composerProps} />} />
            {docked ? (
              <Stack direction="row" sx={{ alignItems: 'flex-start', gap: 0.5, pt: 1 }}>
                <IconButton size="small" aria-label="Back to the conversation" onClick={() => setDocked(false)} sx={{ mt: 1 }}>
                  <ArrowBackRoundedIcon fontSize="small" />
                </IconButton>
                <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                  <AskComposer {...composerProps} followUp autoFocus />
                </Box>
              </Stack>
            ) : (
              <ThreadPrimitive.If empty={false}>
                <AskComposer {...composerProps} followUp />
              </ThreadPrimitive.If>
            )}
          </Box>
        </AskLinkContext.Provider>
      </AskContext.Provider>
    </AssistantRuntimeProvider>
  );
}

OwnerChat.propTypes = { workspace: PropTypes.object.isRequired };

/**
 * ESCAPE CLOSES, FROM INSIDE THE FRAME. Once the composer has focus the key
 * lands in this document, and the loader on the host page never sees it — so
 * the widget posts the same close its header button does. A MUI dialog that
 * is open owns Escape (it closes itself); the widget stays.
 */
function useEscapeCloses() {
  React.useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"]')) return;
      closeWidget();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Session → roster → workspace; no session → the guide. */
function Widget() {
  const [state, setState] = React.useState({ phase: 'loading', workspace: null });
  useEscapeCloses();
  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      const session = await ensureSession();
      if (cancelled) return;
      if (!session) {
        setState({ phase: 'guide', workspace: null });
        return;
      }
      try {
        const res = await fetch('/workspaces', { credentials: 'include' });
        const roster = res.ok ? await res.json() : [];
        const workspace = Array.isArray(roster) ? pickWorkspace(roster) : null;
        if (!cancelled) setState(workspace ? { phase: 'owner', workspace } : { phase: 'guide', workspace: null });
      } catch {
        if (!cancelled) setState({ phase: 'guide', workspace: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const box = useVisualViewport();
  return (
    <Box
      sx={{
        position: 'fixed',
        left: 0,
        right: 0,
        top: box.top,
        height: box.height,
        display: 'flex',
        flexDirection: 'column',
        bgcolor: 'background.paper',
        overflow: 'hidden',
      }}
    >
      {state.phase === 'loading' ? (
        <Header title="Convertlyft" appHref="/app" />
      ) : state.phase === 'owner' ? (
        <OwnerChat workspace={state.workspace} />
      ) : (
        <GuideChat header={<Header title="Ask Convertlyft" appHref="/app" />} />
      )}
    </Box>
  );
}

// Ask switched off (askSwitch.js): no marketing page loads this frame any
// more, and /app/widget opened directly mounts nothing — not the owner chat,
// not the guide.
if (askEnabled()) {
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <AppTheme forceLight>
        <CssBaseline enableColorScheme />
        <Widget />
      </AppTheme>
    </React.StrictMode>,
  );
}
