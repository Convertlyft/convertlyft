import { ImageResponse } from 'next/og';

/**
 * The social share card (1200×630), drawn from docs/BRAND.md: dark paper
 * ground (dark is primary — owner decision 2026-08-12), the two-tone c-lift
 * mark (c ink, chevron green — the same lockup every shipped surface draws),
 * lowercase wordmark, and the promise. No numbers, no claims: this card sells
 * the same honesty the landing does.
 *
 * Judgment call: the type inside the image is next/og's bundled default
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * one static card. Not worth it.
 */

export const alt = 'convertlyft — Your conversion team, on autopilot.';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

// Brand tokens (docs/BRAND.md §Color, dark — the primary theme) — literal
// because this file renders off-DOM, where CSS variables don't exist.
const INK = '#e8edf2';
const PAPER = '#0d1520';
const GREEN = '#35b287';
const MUTED = '#97a3b0';

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '0 96px',
          backgroundColor: PAPER,
          color: INK,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 26 }}>
          <svg width="84" height="84" viewBox="0 0 24 24">
            <path
              d="M17.75 16.82 A7.5 7.5 0 1 1 17.75 7.18"
              fill="none"
              stroke={INK}
              strokeWidth="4"
              strokeLinecap="round"
            />
            <path
              d="M19.34 3.29 L21.64 3.29 L21.64 5.59"
              fill="none"
              stroke={GREEN}
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <div style={{ display: 'flex', fontSize: 60, fontWeight: 700, letterSpacing: '-0.01em' }}>
            convertlyft
          </div>
        </div>
        <div
          style={{
            display: 'flex',
            marginTop: 54,
            maxWidth: 940,
            fontSize: 74,
            fontWeight: 700,
            letterSpacing: '-0.015em',
            lineHeight: 1.12,
          }}
        >
          Your conversion team, on autopilot.
        </div>
        <div style={{ display: 'flex', marginTop: 30, fontSize: 32, color: MUTED }}>
          A morning digest that says what to fix, in plain English.
        </div>
      </div>
    ),
    size,
  );
}
