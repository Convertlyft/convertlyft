'use client';

import { useState } from 'react';

/**
 * "Copy fix instructions for my builder" (CVL-78 / T3).
 *
 * The manual leg of the loop, for the customer with no repo connected: the
 * text is a paste-ready message for whatever built their site, or for the
 * person who did. It is templated server-side from the finding's own stored
 * fields (lib/fix-instructions) — this component only shows it and copies it.
 *
 * It always renders BEHIND its row's disclosure (PRD A4d): the row's one
 * primary action is the deep link into the section that owns the finding, and
 * a second button at the same level would make the reader choose between them.
 *
 * The text stays visible and selectable whether or not the clipboard is
 * available — same rule as the install snippet card, and for the same reason:
 * a clipboard permission prompt must never be the only way to get the words.
 */
export default function CopyFix({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable (permissions, insecure context) — the text above
      // is still there to select by hand.
    }
  }

  return (
    <div className="fix">
      <pre>{text}</pre>
      <button type="button" className="btn2" onClick={() => void copy()}>
        {copied ? 'Copied' : 'Copy fix instructions for my builder'}
      </button>
    </div>
  );
}
