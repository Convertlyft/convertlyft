'use client';

import { useEffect, useState } from 'react';

/**
 * CVL-175 — the device-approval screen. The one rule this component exists
 * to hold: NOTHING IS APPROVED before the client and its exact scopes are on
 * screen. There is no path from "typed a code" to "approved" that skips the
 * lookup — the button that grants access does not even render until the
 * lookup response is in state.
 */

interface Lookup {
  client_id: string;
  scopes: string[];
  expired: boolean;
}

type Phase =
  | { kind: 'entering' }
  | { kind: 'loading' }
  | { kind: 'not_found' }
  | { kind: 'ready'; info: Lookup }
  | { kind: 'deciding'; info: Lookup }
  | { kind: 'decided'; outcome: 'approved' | 'denied' | 'failed' };

async function post(url: string, userCode: string): Promise<boolean> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_code: userCode }),
  }).catch(() => null);
  return res?.ok ?? false;
}

export default function DeviceApproval({ initialUserCode }: { initialUserCode: string }) {
  const [userCode, setUserCode] = useState(initialUserCode);
  const [phase, setPhase] = useState<Phase>(initialUserCode ? { kind: 'loading' } : { kind: 'entering' });

  useEffect(() => {
    if (phase.kind !== 'loading') return;
    let live = true;
    void (async () => {
      const res = await fetch(`/api/tokens/device/lookup?user_code=${encodeURIComponent(userCode)}`).catch(
        () => null,
      );
      if (!live) return;
      if (!res?.ok) {
        setPhase({ kind: 'not_found' });
        return;
      }
      const info = (await res.json().catch(() => null)) as Lookup | null;
      if (!info || info.expired) {
        setPhase({ kind: 'not_found' });
        return;
      }
      setPhase({ kind: 'ready', info });
    })();
    return () => {
      live = false;
    };
  }, [phase.kind, userCode]);

  const lookUp = (code: string): void => {
    setUserCode(code);
    setPhase({ kind: 'loading' });
  };

  const decide = async (approve: boolean, info: Lookup): Promise<void> => {
    // A busy phase, not just a disabled prop derived from the current phase:
    // this is what stops a double-tap firing two decisions on the same code
    // (approve+approve, or approve+deny) before the first response lands.
    setPhase({ kind: 'deciding', info });
    const ok = await post(approve ? '/api/tokens/device/approve' : '/api/tokens/device/deny', userCode);
    setPhase({ kind: 'decided', outcome: ok ? (approve ? 'approved' : 'denied') : 'failed' });
  };

  return (
    <div className="panel">
      <div className="panel-h">
        <span className="sub">approve a device</span>
      </div>

      {phase.kind === 'entering' && (
        <div className="setrow">
          <form
            className="addrow"
            onSubmit={(e) => {
              e.preventDefault();
              const code = new FormData(e.currentTarget).get('code');
              if (typeof code === 'string' && code.trim() !== '') lookUp(code.trim());
            }}
          >
            <input className="input" name="code" placeholder="XXXX-XXXX" autoComplete="off" />
            <button type="submit" className="btn2">
              Continue
            </button>
          </form>
        </div>
      )}

      {phase.kind === 'loading' && (
        <div className="setrow">
          <span className="val">Looking that up…</span>
        </div>
      )}

      {phase.kind === 'not_found' && (
        <div className="setrow">
          <span className="val fail">
            That code is not waiting for approval — it may have expired, or already been used.
          </span>
        </div>
      )}

      {(phase.kind === 'ready' || phase.kind === 'deciding') && (
        <>
          <div className="setrow">
            <span className="sub">requesting client</span>
            <span className="val">{phase.info.client_id}</span>
          </div>
          <div className="setrow">
            <span className="sub">scopes</span>
            <span className="val">{phase.info.scopes.join(', ')}</span>
          </div>
          <div className="panel-b">
            <div className="addrow">
              <button
                type="button"
                className="btn2"
                disabled={phase.kind === 'deciding'}
                onClick={() => void decide(true, phase.info)}
              >
                {phase.kind === 'deciding' ? 'Working…' : 'Approve'}
              </button>
              <button
                type="button"
                className="btn2"
                disabled={phase.kind === 'deciding'}
                onClick={() => void decide(false, phase.info)}
              >
                {phase.kind === 'deciding' ? 'Working…' : 'Deny'}
              </button>
            </div>
          </div>
        </>
      )}

      {phase.kind === 'decided' && (
        <div className="setrow">
          <span className={phase.outcome === 'failed' ? 'val fail' : 'val'}>
            {phase.outcome === 'approved'
              ? 'Approved. The device can now finish signing in.'
              : phase.outcome === 'denied'
                ? 'Denied. Nothing was granted.'
                : 'We could not reach the server. Nothing was decided — try again.'}
          </span>
        </div>
      )}
    </div>
  );
}
