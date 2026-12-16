'use client';

import { useCallback, useEffect, useState } from 'react';
import ChannelCard, { type Channel, type ConnectPhase } from './channel-card';
import {
  CATALOG_SLUGS,
  CHANNEL_COPY,
  CONNECT_NOT_ENABLED_LINE,
  CONNECT_RETRY_LINE,
  isNativeSlug,
  type ChannelCopy,
} from './copy';

/**
 * Connect S5 (CVL-127) — the one channel-cards section, used by BOTH journey
 * surfaces: the dashboard Channels page and the onboarding wizard's "Connect
 * your channels" step. One component so the cards a skipper finds later are
 * exactly the cards the wizard offered (PRD: "the same cards").
 *
 * Renders the FULL catalog the server answers — five providers, gated ones
 * included. The connect flow (mint → popup → blur/focus arm → bounded
 * "Finishing connection…" poll) lives here; one flow is in flight at a time.
 */

/** How long the return-poll asks before giving the button back. */
const POLL_TOTAL_MS = 20_000;
const POLL_STEP_MS = 4_000;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Copy for a provider the copy catalog doesn't know (a new server-side slug
 *  before its card copy ships): the slug itself, claiming nothing. */
function fallbackCopy(provider: string): ChannelCopy {
  return { title: provider, consent: [], readable: '', reauth: '', assetKind: 'selection' };
}

export default function ChannelCards() {
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [role, setRole] = useState<'owner' | 'member' | null>(null);
  // 'armed' = a consent link is out (tab opened, or offered as a plain link
  // after a blocked popup) and the blur→focus listeners are watching. Only
  // that cycle moves armed → waiting; nothing else starts the poll.
  const [phase, setPhase] = useState<ConnectPhase>('idle');
  /** Which provider's card owns the in-flight connect flow. */
  const [activeProvider, setActiveProvider] = useState<string | null>(null);
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);

  const refreshChannels = useCallback(async (): Promise<void> => {
    const res = await fetch('/api/connect/channels?refresh=true').catch(() => null);
    if (!res?.ok) return;
    const body = (await res.json()) as { channels: Channel[] };
    setChannels(body.channels);
  }, []);

  useEffect(() => {
    // refresh=true: the load read reconciles, so a consent finished in
    // another tab (or before a reload) is confirmed without a button press.
    // The server debounces its own Pipedream traffic.
    void refreshChannels();
    // The role comes from the same API Settings trusts for it, so this
    // section cannot disagree with that one about who may press Connect.
    void fetch('/api/members')
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { you: { role: 'owner' | 'member' } } | null) => {
        if (body) setRole(body.you.role);
      })
      .catch(() => {});
  }, [refreshChannels]);

  // Armed: watch for a REAL blur→focus cycle. The consent tab taking focus
  // (window blur, or the document going hidden) and giving it back is the
  // only path into 'waiting' — if focus never leaves (popup blocked and the
  // link never clicked), there is no consent in flight to poll for.
  useEffect(() => {
    if (phase !== 'armed') return;
    let lostFocus = false;
    const onBlur = (): void => {
      lostFocus = true;
    };
    const onFocus = (): void => {
      if (lostFocus) setPhase('waiting');
    };
    const onVisibility = (): void => {
      if (document.hidden) lostFocus = true;
      else if (lostFocus) setPhase('waiting');
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [phase]);

  // The "Finishing connection…" poll — entered only via the blur→focus path
  // above: refresh=true until the server confirms THE provider that armed
  // the flow, bounded. An unconfirmed connection is not a connection.
  useEffect(() => {
    if (phase !== 'waiting' || !activeProvider) return;
    let cancelled = false;

    async function poll(): Promise<void> {
      const deadline = Date.now() + POLL_TOTAL_MS;
      for (;;) {
        const res = await fetch('/api/connect/channels?refresh=true').catch(() => null);
        if (cancelled) return;
        if (res?.ok) {
          const body = (await res.json()) as { channels: Channel[] };
          setChannels(body.channels);
          if (
            body.channels.find((c) => c.provider === activeProvider)?.status === 'connected'
          ) {
            setPhase('idle');
            setActiveProvider(null);
            return;
          }
        }
        if (Date.now() + POLL_STEP_MS > deadline) break;
        await sleep(POLL_STEP_MS);
        if (cancelled) return;
      }
      if (!cancelled) setPhase('unconfirmed');
    }

    void poll();
    return () => {
      cancelled = true;
    };
  }, [phase, activeProvider]);

  async function connect(provider: string): Promise<void> {
    setConnectError(null);
    setBlockedUrl(null);
    setActiveProvider(provider);
    setPhase('minting');
    // CVL-15: a native provider's consent screen is GitHub's own installation
    // page, not a minted Pipedream link — different route, same `{ url }` back,
    // so everything after this line is unchanged. Written as a branch rather
    // than as a static route shadowing `[provider]/link`, because "Next
    // resolves static before dynamic" is not something the next reader of this
    // file should have to know.
    const path = isNativeSlug(provider)
      ? '/api/connect/github/install'
      : `/api/connect/${provider}/link`;
    const res = await fetch(path, { method: 'POST' }).catch(() => null);
    if (!res?.ok) {
      // activeProvider stays set so the failed card is the one showing the
      // error; where the error IS retryable, the next Connect press takes the
      // flow over.
      setPhase('idle');
      // CVL-292: read the refusal instead of collapsing every one of them into
      // "Try again." `502 mint_failed` is the link route's word for "this
      // deployment has no Pipedream credentials, so the mint threw" — it will
      // answer that on every press until three environment variables are set,
      // and an owner pressing it again is being sent to do something that
      // cannot work. A 500 or a dropped connection genuinely might.
      const body = (await res?.json().catch(() => null)) as { error?: string } | null;
      setConnectError(
        res?.status === 502 && body?.error === 'mint_failed' ? CONNECT_NOT_ENABLED_LINE : CONNECT_RETRY_LINE,
      );
      return;
    }
    const { url } = (await res.json()) as { url: string };
    const popup = window.open(url, '_blank', 'noopener');
    if (!popup) {
      // Popup blocked: hand the person the link itself and stay put. The
      // blur→focus listeners are armed either way, so clicking the link
      // still leads to the waiting poll on return.
      setBlockedUrl(url);
    }
    setPhase('armed');
  }

  // The catalog order comes from the server response; before it answers we
  // render CATALOG_SLUGS — the same order, pinned by test — so the cards
  // appear instantly and never reorder when the fetch lands. Gated copy is
  // the CARD's own concern (it resolves GATED_COPY itself).
  const catalog: readonly string[] = channels?.map((c) => c.provider) ?? CATALOG_SLUGS;

  return (
    // CVL-202 seam 5. The `.v9` scope lives on THIS component, not on the page,
    // because both journey surfaces render it: `/app/channels` and the
    // onboarding wizard's connect step, which sits inside `.cvl-auth`. Scoping
    // it here is what makes the cards identical in both, which is the whole
    // reason there is one component (PRD: "the same cards").
    <div className="v9 cardlist">
      {catalog.map((provider) => {
        const owns = activeProvider === provider;
        return (
          <ChannelCard
            key={provider}
            provider={provider}
            copy={
              (CHANNEL_COPY as Record<string, ChannelCopy | undefined>)[provider] ??
              fallbackCopy(provider)
            }
            channel={channels?.find((c) => c.provider === provider) ?? null}
            loaded={channels !== null}
            role={role}
            phase={owns ? phase : 'idle'}
            blockedUrl={owns ? blockedUrl : null}
            connectError={owns ? connectError : null}
            onConnect={() => void connect(provider)}
            onRefresh={refreshChannels}
          />
        );
      })}
    </div>
  );
}
