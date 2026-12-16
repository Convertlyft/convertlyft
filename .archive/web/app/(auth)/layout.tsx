import type { ReactNode } from 'react';
import './auth-draft.css';

/**
 * Shared shell for the sign-in / sign-up / reset / onboarding views: the
 * design draft's `.authpage` — brand lockup on top, one centered column
 * beneath (docs/design/page-draft/index.html, views v-signin/v-signup/
 * v-onboard).
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="cvl-auth authpage">
      <a className="brand" href="/">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M17.75 16.82 A7.5 7.5 0 1 1 17.75 7.18"
            fill="none"
            stroke="currentColor"
            strokeWidth="4"
            strokeLinecap="round"
          />
          <path
            d="M19.34 3.29 L21.64 3.29 L21.64 5.59"
            fill="none"
            stroke="var(--green)"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="word">convertlyft</span>
      </a>
      {children}
    </div>
  );
}
