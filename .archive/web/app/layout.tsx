import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { preload } from 'react-dom';
import './globals.css';
// The design draft's tokens + brand lockup, shared by .cvl-auth / .cvl-app /
// .cvl-home. Loaded from the root so every scoped stylesheet can override it.
import './draft-tokens.css';
// CVL-202: the v9 framework layer. Imported AFTER the token files so it can
// alias their brand values, and it defines no colour of its own.
import './v9.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://convertlyft.example'),
  title: 'Convertlyft',
  description: 'Your conversion team, on autopilot.',
  // Social cards lead with the promise (docs/BRAND.md). The description is
  // the same honest sentence the landing opens with — no numbers, no
  // superlatives, nothing the shipped product doesn't do.
  openGraph: {
    title: 'Your conversion team, on autopilot.',
    description:
      'Convertlyft watches your site the way a senior operator would — funnel, behavior, errors, speed and where your sales come from — and tells you each morning what to fix, in plain English.',
    siteName: 'Convertlyft',
    type: 'website',
    locale: 'en',
  },
  twitter: {
    card: 'summary_large_image',
  },
};

// Next 16 wants themeColor in the viewport export, not metadata.
export const viewport: Viewport = {
  themeColor: '#0d1520', // dark paper — dark is primary (owner, 2026-08-12)
};

export default function RootLayout({ children }: { children: ReactNode }) {
  // [removed when published: a note that named a real site or a private business detail]
  // Preload the two above-the-fold weights (400/700); Medium (500) is
  // below-the-fold and loads on use. crossOrigin is required — font preloads
  // are CORS requests even same-origin. ReactDOM.preload (not literal <link>
  // tags): React emits the hint into <head> exactly once, where a rendered
  // tag gets hoisted AND float-emitted, shipping every preload twice.
  preload('/fonts/Dubai-Regular.woff2', { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' });
  preload('/fonts/Dubai-Bold.woff2', { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' });
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
