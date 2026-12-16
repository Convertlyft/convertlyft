'use client';

import { useState } from 'react';

interface ConvertlyftWindow extends Window {
  convertlyft?: {
    track: (eventKey: string, properties?: Record<string, unknown>) => void;
    identify: (email: string) => void;
  };
}

const ACTIONS: Array<{
  label: string;
  /** The event name this lands under on the dashboard — the whole point of
   *  the practice page is learning which click becomes which row. */
  eventKey: string;
  properties?: Record<string, unknown>;
}> = [
  { label: 'Simulate a visit', eventKey: 'pageview', properties: { url: '/try' } },
  { label: 'Someone added to cart', eventKey: 'add_to_cart', properties: { sku: 'practice-item' } },
  { label: 'Someone bought', eventKey: 'purchase', properties: { revenue: 19.99 } },
];

/**
 * The practice actions. They are peers, so they share one weight (.choice,
 * the wizard's pick tile) and leave the single green button below them as the
 * only primary — the way out to the dashboard.
 */
export default function TryButtons() {
  const [sent, setSent] = useState<string | null>(null);

  function fire(action: (typeof ACTIONS)[number]) {
    try {
      (window as ConvertlyftWindow).convertlyft?.track(action.eventKey, action.properties ?? {});
      setSent(action.eventKey);
    } catch {
      // The tracker never throws; belt-and-suspenders for the practice page.
    }
  }

  return (
    <>
      <div className="trylist">
        {ACTIONS.map((action) => (
          <button key={action.eventKey} onClick={() => fire(action)} className="choice" type="button">
            <h3>{action.label}</h3>
            <p>
              Arrives as <b>{action.eventKey}</b>
            </p>
          </button>
        ))}
      </div>
      {/* role=status so the confirmation is announced, not just drawn. */}
      <p className="sent" role="status">
        {sent ? (
          <>
            <span className="pulse ok" />
            <span>
              Sent <b>{sent}</b> — it shows on your dashboard in a second or two.
            </span>
          </>
        ) : null}
      </p>
    </>
  );
}
