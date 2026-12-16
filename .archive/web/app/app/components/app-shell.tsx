'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import FilterBar, { rangeLabel, type FilterState, type FilterValues } from '../filter-bar';
import WorkspaceSwitcher from './workspace-switcher';
import type { WorkspaceInfo } from '../use-workspace';
import { CommandPalette, type PaletteItem } from './command-palette';

/**
 * The dashboard shell drawn in the design draft (docs/design/page-draft,
 * tpl-shell): sidebar with the brand lockup, the workspace, and the section
 * nav; a topbar carrying the section title and the range pill.
 *
 * PRD A1: the range pill stays each section's default face and the shipped
 * filter bar opens behind it, so the one-breath read survives while every
 * filter the bar sends still reaches the section's report API.
 *
 * Only the sections this epic has shipped appear in the nav — SEO, Live
 * events, Agent and Changes arrive with their own slices, and the draft's own
 * rule is that nothing links to an unshipped view. Issues joined the "Act"
 * group with CVL-79 / T4; Settings joined the ungrouped tail with CVL-80 / T5.
 *
 * Nav order and grouping are the draft's (tpl-shell "Watch" / "Act") with the
 * unshipped items removed; route names follow the draft's own view ids (#cro,
 * #errors, #perf, #issues, #settings), matching how S4 mapped #paid to
 * /app/paid.
 */

const WATCH: Array<{ href: string; label: string; icon: ReactNode }> = [
  {
    href: '/app',
    label: 'Overview',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="1.5" />
        <rect x="13" y="3.5" width="7.5" height="7.5" rx="1.5" />
        <rect x="3.5" y="13" width="7.5" height="7.5" rx="1.5" />
        <rect x="13" y="13" width="7.5" height="7.5" rx="1.5" />
      </svg>
    ),
  },
  {
    href: '/app/cro',
    label: 'Funnel & behavior',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 5h16M6.5 12h11M9.5 19h5" />
      </svg>
    ),
  },
  {
    href: '/app/replays',
    label: 'Session replays',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4.5" width="18" height="15" rx="2" />
        <path d="M10.5 9.5l4.5 2.5-4.5 2.5z" />
      </svg>
    ),
  },
  {
    href: '/app/paid',
    label: 'Paid media',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4.5" />
        <circle cx="12" cy="12" r="1" />
      </svg>
    ),
  },
  {
    href: '/app/errors',
    label: 'Errors',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3.5 21.5 20h-19L12 3.5Z" />
        <path d="M12 10v4.5M12 17.5v.5" />
      </svg>
    ),
  },
  {
    href: '/app/perf',
    label: 'Performance',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4.5 13.5a7.5 7.5 0 1 1 15 0" />
        <path d="M12 13.5 16 9" />
      </svg>
    ),
  },
  {
    href: '/app/search',
    label: 'Search',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="M15.4 15.4L20 20" />
      </svg>
    ),
  },
];

const ACT: Array<{ href: string; label: string; icon: ReactNode }> = [
  {
    href: '/app/issues',
    label: 'Issues',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="8.5" />
        <path d="M8.5 12l2.3 2.3L15.5 9.5" />
      </svg>
    ),
  },
  {
    href: '/app/approvals',
    label: 'Approvals',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 6h11M4 12h11M4 18h7" />
        <path d="M17 16.5l1.8 1.8L22 15" />
      </svg>
    ),
  },
  {
    href: '/app/activity',
    label: 'Activity',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 12h4l2.5-6 5 12 2.5-6h4" />
      </svg>
    ),
  },
];

/** Channels (Connect S1, CVL-123) sits with Settings in the ungrouped tail:
 *  granting access is configuration, not watching or acting. */
const CHANNELS = {
  href: '/app/channels',
  label: 'Channels',
  icon: (
    <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  ),
};

/** The draft draws Settings last, below the groups and with no group label. */
const SETTINGS = {
  href: '/app/settings',
  label: 'Settings',
  icon: (
    <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1" />
    </svg>
  ),
};

/**
 * The way out. POST /api/auth/logout has cleared both cookies since CVL-25,
 * but nothing ever called it — a person on a shared machine could not sign
 * out at all. It lives in the shell so every section carries it.
 *
 * Lands on /signin whatever the route answers: a browser that believes it is
 * signed out must never be left sitting on the dashboard, and /signin is the
 * honest place to find out whether the cookies really went.
 */
function SignOut() {
  const [going, setGoing] = useState(false);

  async function signOut() {
    setGoing(true);
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Offline or dropped — the redirect below still gets them off the
      // dashboard, and the cookies expire server-side on the next reach.
    }
    window.location.href = '/signin';
  }

  return (
    <button type="button" className="signout" onClick={() => void signOut()} disabled={going}>
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
        <path d="M10 17l-5-5 5-5M5 12h11" />
      </svg>
      {going ? 'Signing out…' : 'Sign out'}
    </button>
  );
}

/**
 * CVL-202 — what ⌘K can reach, derived from what the sidebar renders.
 *
 * The prototype's list carried fixture rows ("Review the postcode fix — 2
 * credits") out of `_story.json`. Those are prototype figures and no prototype
 * figure reaches this app, so the palette offers navigation only until there is
 * a real action behind a real number.
 */
const PALETTE_ITEMS: readonly PaletteItem[] = [...WATCH, ...ACT, CHANNELS, SETTINGS].map((item) => ({
  href: item.href,
  label: `Go to ${item.label}`,
}));

export default function AppShell({
  title,
  current,
  workspace,
  filters,
  onFiltersChange,
  topbarExtra,
  children,
}: {
  title: string;
  current: string;
  workspace: WorkspaceInfo;
  /** Omitted by sections that have no range to filter — see the Issues board,
   *  which is a queue rather than a report. A range pill that narrowed nothing
   *  would be the silent no-op PRD A1 / panel-v2 H4 forbid. */
  filters?: FilterState;
  onFiltersChange?: (next: FilterState) => void;
  /** Section-owned topbar control, drawn where the range pill would sit. */
  topbarExtra?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<FilterValues>({ sources: [], campaigns: [] });
  const filtered = filters !== undefined && onFiltersChange !== undefined;

  // Real source/campaign values for the dropdowns — the same list the funnel
  // filter bar has always used. Never fetched for a section with no filter bar.
  useEffect(() => {
    if (!filtered) return;
    fetch(`/api/funnel-report/filter-values?funnel_id=${encodeURIComponent(workspace.funnel_id)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: FilterValues | null) => {
        if (data) setValues(data);
      })
      .catch(() => {});
  }, [workspace.funnel_id, filtered]);

  return (
    <div className="app">
      {/* CVL-202 — ⌘K, built from the nav rather than from its own list of
          routes: a second copy is a second place for a route to be renamed,
          and the drift shows up as a command that goes nowhere. */}
      <CommandPalette items={PALETTE_ITEMS} />
      <aside className="side" aria-label="App navigation">
        <a className="brand" href="/app">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M17.75 16.82 A7.5 7.5 0 1 1 17.75 7.18" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
            <path d="M19.34 3.29 L21.64 3.29 L21.64 5.59" fill="none" stroke="var(--green)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="word">convertlyft</span>
        </a>
        <div className="ws">{workspace.name}</div>
        {/* The draft's workspace control; renders only when there is more
            than one workspace to switch between. */}
        <WorkspaceSwitcher currentId={workspace.workspace_id} />
        <div className="grp">Watch</div>
        {WATCH.map((item) => (
          <Link
            key={item.href}
            className="item"
            href={item.href}
            aria-current={item.href === current ? 'true' : undefined}
          >
            {item.icon}
            {item.label}
          </Link>
        ))}
        <div className="grp">Act</div>
        {ACT.map((item) => (
          <Link
            key={item.href}
            className="item"
            href={item.href}
            aria-current={item.href === current ? 'true' : undefined}
          >
            {item.icon}
            {item.label}
          </Link>
        ))}
        {[CHANNELS, SETTINGS].map((item) => (
          <Link
            key={item.href}
            className="item"
            href={item.href}
            aria-current={item.href === current ? 'true' : undefined}
          >
            {item.icon}
            {item.label}
          </Link>
        ))}
        <SignOut />
      </aside>
      <div className="main">
        <div className="topbar">
          <h1>{title}</h1>
          {filtered ? (
            <button
              type="button"
              className="range"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <rect x="4" y="5" width="16" height="15" rx="2" />
                <path d="M4 10h16M8 3v4M16 3v4" />
              </svg>
              {rangeLabel(filters!.range)}
              {filters!.source || filters!.campaign ? ' · filtered' : ''}
            </button>
          ) : null}
          {topbarExtra}
          {filtered && open ? (
            <FilterBar value={filters!} values={values} onChange={onFiltersChange!} />
          ) : null}
        </div>
        {children}
      </div>
    </div>
  );
}
