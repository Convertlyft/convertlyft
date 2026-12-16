import type { ReactNode } from 'react';
import './dashboard-draft.css';

/**
 * Dashboard shell scope (CVL-67 / S4). The draft's app tokens live under
 * `.cvl-app` so they cannot collide with app/globals.css by load order — the
 * same containment the auth surfaces use.
 *
 * The wow reskin (owner directive 2026-08-19, see dashboard-draft.css) adds
 * the marketing site's type: Space Grotesk heads, Inter body, JetBrains Mono
 * numerals. Loaded here so only the signed-in app pays for them — auth,
 * [removed when published: a note that named a real site or a private business detail]
 * <head> exactly once.
 */
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <div className="cvl-app">
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      <link
        rel="stylesheet"
        href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&display=swap"
      />
      {children}
    </div>
  );
}
