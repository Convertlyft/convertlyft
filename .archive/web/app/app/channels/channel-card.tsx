'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  ASSETS_UNAVAILABLE_LINE,
  DEV_CONSTRAINTS_LINE,
  DISCONNECT_CANCEL_LABEL,
  DISCONNECT_CONFIRM_LABEL,
  DISCONNECT_FAILED_LINE,
  DISCONNECT_LABEL,
  DISCONNECT_PROMPT,
  BROKER_UNCONFIGURED_LINE,
  GATED_COPY,
  HOW_IT_WORKS_NOTE,
  isDeployTargetSlug,
  isNativeSlug,
  PUSH_COPY,
  type DeployTargetSlug,
  NATIVE_DISCONNECTED_LINE,
  NATIVE_DISCONNECTED_TAG_LINE,
  NATIVE_HOW_IT_WORKS_NOTE,
  NATIVE_REMOVAL_LABEL,
  NATIVE_REMOVAL_URL,
  PILOT_PENDING_LINE,
  READ_ONLY_NOTE,
  REVOKE_INCOMPLETE_LINE,
  SELECTION_PROMPT,
  SELECTION_WAITING_MEMBER,
  UNCONFIRMED_LINE,
  type ChannelCopy,
} from './copy';

/**
 * Connect S3 (CVL-125) — one channel card. The card never claims more than
 * the server proved (the S1 rule, unchanged), and adds the asset-selection
 * step: a connected channel without a chosen asset asks, in plain words,
 * which one belongs to this site; a connected channel with one shows it and
 * offers Change, which re-runs selection without new consent.
 */

export interface Channel {
  provider: string;
  availability?: 'available' | 'not_available_yet' | 'pilot_pending';
  status: 'connected' | 'needs_reauth' | 'disconnected' | null;
  environment: string;
  asset_ref: string | null;
  asset_label: string | null;
  pending: 'selection' | null;
  revoke_incomplete: boolean;
  /** CVL-15: whether the Pipedream pilot constraints apply to THIS channel.
   *  Optional so a caller that predates the field still renders; absent reads
   *  as "no constraint stated", which is the safe direction — a claim about
   *  weekly expiry is one this card should make only when the server said so. */
  dev_constraints?: boolean;
  unavailable_reason?: 'gated' | 'broker_unconfigured' | null;
  last_ok_at: string | null;
}

export type ConnectPhase = 'idle' | 'minting' | 'armed' | 'waiting' | 'unconfirmed';

interface Choice {
  id: string;
  label: string;
}

interface ChannelCardProps {
  provider: string;
  copy: ChannelCopy;
  /** null while the channels list is loading. */
  channel: Channel | null;
  loaded: boolean;
  role: 'owner' | 'member' | null;
  /** The connect flow's phase FOR THIS PROVIDER ('idle' when another card owns it). */
  phase: ConnectPhase;
  blockedUrl: string | null;
  connectError: string | null;
  onConnect: () => void;
  /** Re-fetch the channels list (after a selection save). */
  onRefresh: () => Promise<void>;
}

/**
 * CVL-15 — the button that opens the install pull request.
 *
 * It says what it will do before it does it, and what happened after. It never
 * says "installed": what it opens is a DRAFT that a person on the customer's
 * side merges, and nothing starts recording until they do.
 *
 * Every message here comes from a fixed list. The route answers with the
 * vault's own five outcomes and a plain `reason` written for a person; a
 * vendor string cannot reach this component because the route never puts one
 * in the body.
 *
 * CVL-257 — IT TAKES THE PROVIDER NOW. Round one hardcoded
 * `'/api/connect/github/push'` and every word around it, which made
 * `POST /api/connect/gitlab/push` — shipped by CVL-17, tested, and reachable
 * from nothing — an orphan route the product could not press. The path and the
 * copy both come from the channel this card is rendering.
 */
function PushInstall({ provider }: { provider: DeployTargetSlug }) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ text: string; url?: string } | null>(null);

  const words = PUSH_COPY[provider];
  const SAID = words.said;

  async function open(): Promise<void> {
    setBusy(true);
    setOutcome(null);
    const res = await fetch(`/api/connect/${provider}/push`, { method: 'POST' }).catch(() => null);
    setBusy(false);
    const body = (await res?.json().catch(() => null)) as
      | { status?: string; reason?: string; url?: string }
      | null;
    if (!body?.status) {
      setOutcome({ text: SAID.unavailable! });
      return;
    }
    setOutcome({
      // A refusal carries the reason the planner gave — "we could not find a
      // safe place to add the tag", and what it looked for. Far more use than
      // a generic failure, and it is already written for a person.
      text: SAID[body.status] ?? body.reason ?? SAID.unavailable!,
      ...(body.url ? { url: body.url } : {}),
    });
  }

  return (
    <div className="panel-b">
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void open()}>
          {busy ? words.busy : words.idle}
        </button>
      </div>
      {outcome ? (
        <p className="body">
          {outcome.text}
          {outcome.url ? (
            <>
              {' '}
              <a href={outcome.url} target="_blank" rel="noopener noreferrer">
                {words.openLabel}
              </a>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/**
 * CVL-257 — disconnect, which the product had no way to start.
 *
 * `POST /api/connect/[provider]/revoke` has existed since CVL-123, is tested
 * by `76-connect-channels.test.ts`, and was reached by nothing: the card knew
 * how to REPORT a half-finished revoke (`revoke_incomplete`) it had no way to
 * begin. Handing an owner a connect button with no disconnect is a consent
 * surface with one direction.
 *
 * Owner-only, because the route is — this only avoids showing a control that
 * would 403. Two clicks, because a consent decision taken by a mis-click is
 * not one. On success it re-fetches rather than guessing the new state: the
 * row is the authority, and `revoke_incomplete` is a thing only the server
 * knows.
 */
function Disconnect({ provider, onRefresh }: { provider: string; onRefresh: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run(): Promise<void> {
    setBusy(true);
    setFailed(false);
    const res = await fetch(`/api/connect/${provider}/revoke`, { method: 'POST' }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { status?: string } | null;
    setBusy(false);
    if (body?.status !== 'disconnected') {
      // Says nothing changed, because on this route nothing did: the row
      // flips first and is the authority, so a response that is not
      // `disconnected` means the flip did not happen.
      setFailed(true);
      return;
    }
    setAsking(false);
    await onRefresh();
  }

  if (!asking) {
    return (
      <div className="panel-b">
        <div className="actions">
          <button type="button" className="btn" onClick={() => setAsking(true)}>
            {DISCONNECT_LABEL}
          </button>
        </div>
        {failed ? <p className="body">{DISCONNECT_FAILED_LINE}</p> : null}
      </div>
    );
  }

  return (
    <div className="panel-b">
      <p className="body">{DISCONNECT_PROMPT}</p>
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void run()}>
          {DISCONNECT_CONFIRM_LABEL}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => setAsking(false)}>
          {DISCONNECT_CANCEL_LABEL}
        </button>
      </div>
      {failed ? <p className="body">{DISCONNECT_FAILED_LINE}</p> : null}
    </div>
  );
}

/**
 * CVL-233 — the second thing a connected repository can be asked to do.
 *
 * `runRepoScan` had no caller anywhere: CVL-93's scanner, CVL-98's content
 * loop and CVL-151's CRO rule ids all merged green and all were imported by
 * nothing but their own tests, so no draft pull request had ever been opened
 * and none could be. This button is the production path, and it is a button
 * rather than a nightly job because `connections` holds no rows — a timer over
 * an empty table ships as a thing that provably does nothing.
 *
 * IT SAYS WHAT IT DID NOT SEE. A scan is capped at 200 files and GitHub
 * truncates its own listing on a large repository; reporting "nothing to fix"
 * over a partial look is the one sentence this product may not say. So an
 * incomplete scan states its own limit in the same breath as its finding.
 *
 * No new layout, badge or colour — the same `panel-b` / `actions` / `btn` /
 * `body` the install push already uses, one card, two actions.
 */
function RepoScan() {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [links, setLinks] = useState<Array<{ path: string; url: string }>>([]);

  const SAID: Record<string, string> = {
    needs_selection: 'Pick a repository first.',
    needs_reauth: 'The GitHub App needs reconnecting before we can scan.',
    disconnected: 'Connect GitHub first.',
    cannot_list: 'GitHub would not list the files in that repository, so we did not scan it. Nothing was changed.',
    unavailable: 'GitHub did not answer. Nothing was changed — try again in a minute.',
  };

  interface ScanBody {
    status?: string;
    scanned?: number;
    skipped?: number;
    truncated?: boolean;
    complete?: boolean;
    opened?: Array<{ path: string | null; opened: boolean; url: string | null }>;
  }

  async function run(): Promise<void> {
    setBusy(true);
    setOutcome(null);
    setLinks([]);
    const res = await fetch('/api/connect/github/scan', { method: 'POST' }).catch(() => null);
    setBusy(false);
    const body = (await res?.json().catch(() => null)) as ScanBody | null;
    if (body?.status !== 'scanned') {
      setOutcome(SAID[body?.status ?? ''] ?? SAID.unavailable!);
      return;
    }

    const opened = (body.opened ?? []).filter((o) => o.opened && o.url);
    setLinks(opened.map((o) => ({ path: o.path ?? 'a file', url: o.url! })));

    const files = `${body.scanned ?? 0} file${body.scanned === 1 ? '' : 's'}`;
    const found =
      opened.length === 0
        ? 'nothing we can fix by pull request'
        : `${opened.length} draft pull request${opened.length === 1 ? '' : 's'}`;
    // The limit in the same breath as the finding. Without this sentence a
    // scan that saw 200 of 4,000 files reads exactly like a clean repository.
    const limit = body.complete
      ? ''
      : body.truncated
        ? ' GitHub would not list the whole repository, so this is a partial look.'
        : ` We stopped at ${files} and did not read ${body.skipped ?? 0} more, so this is a partial look.`;
    setOutcome(`Scanned ${files} and opened ${found}.${limit}`);
  }

  return (
    <div className="panel-b">
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void run()}>
          {busy ? 'Scanning…' : 'Scan the repository for SEO fixes'}
        </button>
      </div>
      {outcome ? <p className="body">{outcome}</p> : null}
      {links.map((link) => (
        <p className="body" key={link.url}>
          <a href={link.url} target="_blank" rel="noopener noreferrer">
            {link.path}
          </a>
        </p>
      ))}
    </div>
  );
}

export default function ChannelCard({
  provider,
  copy,
  channel,
  loaded,
  role,
  phase,
  blockedUrl,
  connectError,
  onConnect,
  onRefresh,
}: ChannelCardProps) {
  const isOwner = role === 'owner';
  const needsSelection = channel?.pending === 'selection';
  // 'changing' keeps the picker open on an already-selected card.
  const [changing, setChanging] = useState(false);
  const pickerOpen = isOwner && (needsSelection || changing);

  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [choicesFailed, setChoicesFailed] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const fetchChoices = useCallback(async (): Promise<void> => {
    setChoicesFailed(false);
    setChoices(null);
    const res = await fetch(`/api/connect/${provider}/asset`).catch(() => null);
    if (!res?.ok) {
      setChoicesFailed(true);
      return;
    }
    const body = (await res.json()) as { asset_ref: string | null; choices: Choice[] };
    setChoices(body.choices);
    setPick(body.asset_ref ?? body.choices[0]?.id ?? null);
  }, [provider]);

  useEffect(() => {
    if (pickerOpen) void fetchChoices();
  }, [pickerOpen, fetchChoices]);

  async function save(): Promise<void> {
    if (!pick) return;
    setSaving(true);
    setSaveFailed(false);
    const res = await fetch(`/api/connect/${provider}/asset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ asset_ref: pick }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      setSaveFailed(true);
      return;
    }
    setChanging(false);
    await onRefresh();
  }

  const connectButton = (label: string) => (
    <button
      type="button"
      className="btn"
      disabled={phase === 'minting'}
      onClick={onConnect}
    >
      {phase === 'minting' ? 'Opening…' : label}
    </button>
  );

  // CVL-127: a gated provider renders honestly and offers NOTHING to press —
  // never a Connect button that dead-ends. Availability comes from the server
  // row; before it answers, a provider in GATED_COPY is known-gated.
  const availability =
    channel?.availability ?? (GATED_COPY[provider] ? 'not_available_yet' : 'available');
  if (availability !== 'available') {
    const pilot = availability === 'pilot_pending';
    // CVL-292: the reason travels on the row, so the sentence is the right one
    // rather than the nearest one. A brokered provider on a deployment with no
    // Pipedream credentials used to fall through to PILOT_PENDING_LINE, which
    // would have told the owner "pilot access is being enabled for your
    // account" — a claim about their account that is not true of anybody's.
    const line =
      channel?.unavailable_reason === 'broker_unconfigured'
        ? BROKER_UNCONFIGURED_LINE
        : pilot
          ? PILOT_PENDING_LINE
          : (GATED_COPY[provider]?.line ?? PILOT_PENDING_LINE);
    return (
      <div className="card">
        <div className="cardhead">
          <h2>{GATED_COPY[provider]?.title ?? copy.title}</h2>
          <span className="meta">
            <span className="badge gray">{pilot ? 'Pilot access' : 'Not available yet'}</span>
          </span>
        </div>
        <div>
          <p className="body">{line}</p>
        </div>
      </div>
    );
  }

  const picker = (
    <div className="picker">
      <p className="body">{SELECTION_PROMPT}</p>
      {choicesFailed ? (
        <>
          <p className="muted body">
            {ASSETS_UNAVAILABLE_LINE}
          </p>
          <div className="actions">
            <button type="button" className="btn" onClick={() => void fetchChoices()}>
              Try again
            </button>
          </div>
        </>
      ) : choices === null ? (
        <p className="muted body">
          Fetching the list from Google…
        </p>
      ) : choices.length === 0 ? (
        <p className="muted body">
          Google returned nothing to choose from for this account.
        </p>
      ) : (
        <>
          <div className="optlist">
            {choices.map((choice) => (
              <label key={choice.id} className="optrow">
                <input
                  type="radio"
                  name={`asset-${provider}`}
                  checked={pick === choice.id}
                  onChange={() => setPick(choice.id)}
                />{' '}
                {choice.label}
              </label>
            ))}
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn"
              disabled={saving || !pick}
              onClick={() => void save()}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>{' '}
            {changing ? (
              <button type="button" className="btn" onClick={() => setChanging(false)}>
                Cancel
              </button>
            ) : null}
          </div>
          {saveFailed ? (
            <p className="muted body">
              We could not save that choice. Try again.
            </p>
          ) : null}
        </>
      )}
    </div>
  );

  return (
    <div className="card">
      <div className="cardhead">
        <h2>{copy.title}</h2>
        {channel?.environment === 'development' ? (
          <span className="sub">development mode</span>
        ) : null}
        <span className="meta">
          {channel?.status === 'connected' && phase !== 'waiting' ? (
            <span className="badge good">Connected</span>
          ) : channel?.status === 'needs_reauth' ? (
            <span className="badge warn">Needs re-auth</span>
          ) : (
            <span className="badge gray">Not connected</span>
          )}
        </span>
      </div>
      <div>
        {!loaded ? (
          <p className="muted">Checking this channel…</p>
        ) : phase === 'waiting' ? (
          <p className="muted">Finishing connection…</p>
        ) : channel?.status === 'connected' ? (
          <>
            {channel.asset_ref ? (
              <>
                <p className="body">
                  Connected — {copy.assetKind}: {channel.asset_label || channel.asset_ref}
                  {isOwner && !changing ? (
                    <>
                      {' '}
                      <button type="button" className="btn" onClick={() => setChanging(true)}>
                        Change
                      </button>
                    </>
                  ) : null}
                </p>
                {changing ? picker : <p className="body">{copy.readable}</p>}
                {/* CVL-15. The one action a connected native channel offers:
                    open the draft pull request that adds the tag. Owner only,
                    because it writes to their code — the route enforces that
                    too, and this only avoids showing a control that would 403. */}
                {/* CVL-257: gated on having a push route, not on custody.
                    GitLab's route shipped in CVL-17 and `isNativeSlug` — which
                    is true of GitHub alone — is what kept it unreachable. */}
                {isDeployTargetSlug(provider) && isOwner && !changing ? (
                  <PushInstall provider={provider} />
                ) : null}
                {/* CVL-233. The same owner-only condition, for the same
                    reason: opening pull requests against their code is a
                    write, and the route enforces the role too. Still native
                    only: there is no `gitlab/scan` route to call. */}
                {isNativeSlug(provider) && isOwner && !changing ? <RepoScan /> : null}
                {/* CVL-257. Every connected channel, not only the deploy
                    targets — the missing control was missing for all of
                    them. */}
                {isOwner && !changing ? <Disconnect provider={provider} onRefresh={onRefresh} /> : null}
              </>
            ) : isOwner ? (
              picker
            ) : (
              <p className="body">{SELECTION_WAITING_MEMBER}</p>
            )}
            {channel.environment === 'development' && channel.dev_constraints ? (
              // Panel M8: dev-connected channels state the pilot constraint.
              // CVL-15: gated on `dev_constraints`, not on the environment
              // alone. Pilot mode and the weekly expiry are Pipedream's; a
              // native connection has neither, and printing this on a GitHub
              // card would be a fabricated claim about their integration.
              <p className="muted body">
                {DEV_CONSTRAINTS_LINE}
              </p>
            ) : null}
            {channel.last_ok_at ? (
              <p className="muted body">
                Last checked {new Date(channel.last_ok_at).toLocaleString()}
              </p>
            ) : null}
          </>
        ) : channel?.status === 'needs_reauth' ? (
          <>
            <p className="body">{copy.reauth}</p>
            {isOwner ? <div className="actions">{connectButton('Reconnect')}</div> : null}
          </>
        ) : (
          <>
            {phase === 'unconfirmed' ? (
              <p className="body">{UNCONFIRMED_LINE}</p>
            ) : null}
            {/* CVL-15. A native channel that WAS connected has a row, so
                `status` is 'disconnected' rather than null — and the one thing
                this screen must not do is let an owner believe they have
                stopped sending us data. The tag is a line in their own
                repository, merged by a person, and only they can take it out. */}
            {isNativeSlug(provider) && channel?.status === 'disconnected' ? (
              <>
                <p className="body">{NATIVE_DISCONNECTED_LINE}</p>
                <p className="body">{NATIVE_DISCONNECTED_TAG_LINE}</p>
                <p className="body">
                  <a href={NATIVE_REMOVAL_URL} target="_blank" rel="noopener noreferrer">
                    {NATIVE_REMOVAL_LABEL}
                  </a>
                </p>
              </>
            ) : null}
            {copy.consent.map((line) => (
              <p key={line} className="body">
                {line}
              </p>
            ))}
            {isOwner ? <div className="actions">{connectButton('Connect')}</div> : null}
          </>
        )}
        {blockedUrl && phase === 'armed' ? (
          // The browser refused the popup — the minted link, plainly.
          <p className="body">
            <a href={blockedUrl} target="_blank" rel="noopener noreferrer">
              {isNativeSlug(provider) ? 'Open GitHub' : 'Open Google consent'}
            </a>
          </p>
        ) : null}
        {channel?.revoke_incomplete ? (
          <p className="muted body">
            {REVOKE_INCOMPLETE_LINE}
          </p>
        ) : null}
        {connectError ? (
          <p className="muted body">
            {connectError}
          </p>
        ) : null}
      </div>
      <div className="note">
        {role === 'member'
          ? READ_ONLY_NOTE
          : isNativeSlug(provider)
            ? NATIVE_HOW_IT_WORKS_NOTE
            : HOW_IT_WORKS_NOTE}
      </div>
    </div>
  );
}
