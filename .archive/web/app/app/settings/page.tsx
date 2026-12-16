'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell from '../components/app-shell';
import { useWorkspace } from '../use-workspace';
import DepthPanel from './depth-panel';
import MemoryPanel from './memory-panel';

/**
 * Settings (CVL-80 / T5) — the design draft's tpl-settings, cut down to the
 * two things this ticket ships: who is on the workspace, and the site address
 * the screenshot cron photographs.
 *
 * Declared deviations from the draft's tpl-settings:
 *  - REPLACED, and deliberately: the draft's People panel is a read-only row
 *    ("You — owner") under the note "Teammate invites with read-only seats
 *    arrive at launch — one workspace, one owner for now". They arrive here;
 *    the note goes with them. Nothing on this page may say "at launch" about
 *    a control that is on the same page.
 *  - CHANGED: the drawn Workspace panel prints Site as a fixed value. It is a
 *    field, because `site_url` is optional at create and had no edit path —
 *    which left the heatmap naming a gate nobody could close.
 *  - OMITTED: the drawn "Digest time" row. The 06:00 UTC appointment is a job
 *    constant, not a setting; printing it beside two live controls would read
 *    as one.
 *  - OMITTED: the drawn left column entirely — "Your snippet" (which already
 *    has its home on the Overview install card) and "Funnel rules" (whose
 *    editor is the stage-mapping UI, per PRD A3; the draft's "Editable at
 *    launch" chips were dropped in the same amendment). The two panels this
 *    page does build take the drawn two-column slots rather than leaving an
 *    empty half.
 *  - RESTORED, narrowed: the drawn "Server events" panel. It is NOT the
 *    draft's masked key — nothing can read a secret key any more, because the
 *    row holds only its sha256 (CVL-25 / H3). What it offers is the one thing
 *    that was missing: a way to issue a new key when the old one is lost or
 *    suspect. The new key is shown once, here, and nowhere else. It replaces
 *    the previous omission note, which was written when there was no route.
 *  - The draft's "Demo workspace" badge is sample labelling and drops with the
 *    rest of the sample data.
 *  - ADDED (CVL-96 seam 3): "Search positions" — how far down the results we
 *    look, and what that costs, quoted before it is confirmed. It is a
 *    setting rather than a constant because depth is the largest cost lever
 *    in the search-data integration AND the one that decides whether the
 *    product can see the site at all: at the provider's default of 10 a page
 *    sitting at 40 reads as "not in the top 10" every night forever. Its own
 *    file (`depth-panel.tsx`), because it owns a fetch, a control and a
 *    confirmation, and this page is already near the 500-line bound.
 *
 * A read-only member sees this page (it is a read) and is offered no control
 * that would 403 — the role comes from the same API that lists the people.
 */

interface Person {
  user_id: string;
  email: string;
  role: 'owner' | 'member';
  created_at: string;
}

interface PeopleReport {
  you: { user_id: string; role: 'owner' | 'member' };
  members: Person[];
  /** `invite_path` is present for OWNERS only — it carries the invite's token,
   *  which is the proof the claim needs (CVL-25 / H2). */
  pending: Array<{ email: string; created_at: string; invite_path?: string }>;
}

const INVITE_EXPLAINER =
  'A teammate you invite gets a read-only seat: they see every dashboard and ' +
  'the daily digest, and can change nothing. Send them their invite link — it ' +
  'works once, for the address you entered here, and for this workspace only. ' +
  'Anyone else who follows it gets nothing.';

const KEY_EXPLAINER =
  'Your secret key posts events from your own server — orders, closed deals — ' +
  'and reads your reports. It never belongs in your website code. We store ' +
  'only a fingerprint of it, so we cannot show you the one you have: if it is ' +
  'lost or you think someone else has seen it, issue a new one. The old key ' +
  'stops working the moment you do.';

const SITE_EXPLAINER =
  'We photograph this address to draw your click heatmap over a real picture ' +
  'of the page. Leave it empty and your clicks are still recorded — there is ' +
  'just nothing to draw them on.';

const API_EXPLAINER =
  'A token lets a script, a scheduled check or an AI agent read the same ' +
  'numbers you see here — nothing more, and only the parts you tick. You can ' +
  'stop any of them working in one click.';

const READ_ONLY_NOTE =
  'You have a read-only seat on this workspace. Its owner can change these ' +
  'settings.';

/** Until /api/members answers we do not know which of the two above is true,
 *  and telling an owner they are read-only — even for one frame — is a
 *  sentence the product cannot stand behind. */
const LOADING_NOTE = 'Checking who is on this workspace…';

/** The owner's copy of the invite link. The origin comes from the browser, so
 *  a preview deployment hands out a preview link rather than a production one
 *  the invitee cannot reach. */
function CopyInviteLink({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn2"
      onClick={() => {
        void navigator.clipboard
          .writeText(`${window.location.origin}${path}`)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2200);
          })
          .catch(() => {
            // Clipboard blocked — the Withdraw/Invite controls are unaffected.
          });
      }}
    >
      {copied ? 'Link copied' : 'Copy invite link'}
    </button>
  );
}

function Chip({ role }: { role: 'owner' | 'member' }) {
  // A role is a category, not a verdict — muted on both (BRAND.md §Color:
  // semantic colour marks meaning, never category; green marks lift only).
  return <span className="chip mut">{role === 'owner' ? 'Full access' : 'Read-only'}</span>;
}

export default function SettingsPage() {
  const { workspace, loadError } = useWorkspace();
  const [people, setPeople] = useState<PeopleReport | null>(null);
  const [peopleError, setPeopleError] = useState(false);
  const [invite, setInvite] = useState('');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [site, setSite] = useState('');
  const [siteSaved, setSiteSaved] = useState<string | null>(null);
  const [siteError, setSiteError] = useState<string | null>(null);
  const [siteBusy, setSiteBusy] = useState(false);

  const [newKey, setNewKey] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyConfirming, setKeyConfirming] = useState(false);

  // Stable across renders, so the load effect below has one dependency that
  // is a plain value — a per-render closure in the dependency list is the
  // fetch loop tests/45 exists to catch.
  const loadPeople = useCallback(async () => {
    const res = await fetch('/api/members').catch(() => null);
    if (!res?.ok) {
      setPeopleError(true);
      return;
    }
    setPeopleError(false);
    setPeople((await res.json()) as PeopleReport);
  }, []);

  useEffect(() => {
    if (!workspace) return;
    void loadPeople();
  }, [workspace, loadPeople]);

  useEffect(() => {
    if (!workspace) return;
    setSite(workspace.site_url ?? '');
    setSiteSaved(workspace.site_url);
  }, [workspace]);

  async function sendInvite(): Promise<void> {
    const email = invite.trim();
    if (email.length === 0) return;
    setBusy(true);
    setInviteError(null);
    const res = await fetch('/api/members', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const body = (await res?.json().catch(() => null)) as
        | { errors?: Array<{ message?: string }> }
        | null;
      setInviteError(body?.errors?.[0]?.message ?? 'We could not send that invite. Try again.');
      return;
    }
    setInvite('');
    await loadPeople();
  }

  async function remove(email: string): Promise<void> {
    setBusy(true);
    const res = await fetch('/api/members', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) await loadPeople();
  }

  async function saveSite(): Promise<void> {
    if (!workspace) return;
    setSiteBusy(true);
    setSiteError(null);
    const res = await fetch(`/api/workspaces/${workspace.workspace_id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ site_url: site }),
    }).catch(() => null);
    setSiteBusy(false);
    if (!res?.ok) {
      const body = (await res?.json().catch(() => null)) as
        | { errors?: Array<{ message?: string }> }
        | null;
      setSiteError(body?.errors?.[0]?.message ?? 'We could not save that address. Try again.');
      return;
    }
    const saved = ((await res.json()) as { site_url: string | null }).site_url;
    setSiteSaved(saved);
    setSite(saved ?? '');
  }

  async function rotateKey(): Promise<void> {
    if (!workspace) return;
    setKeyBusy(true);
    setKeyError(null);
    const res = await fetch(`/api/workspaces/${workspace.workspace_id}/secret-key`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    }).catch(() => null);
    setKeyBusy(false);
    setKeyConfirming(false);
    if (!res?.ok) {
      setKeyError('We could not issue a new key. Your existing key is unchanged.');
      return;
    }
    setNewKey(((await res.json()) as { secret_key: string }).secret_key);
  }

  if (!workspace) {
    return (
      <main className="container">
        <p className="muted">
          {loadError
            ? 'We could not open your workspace. Please refresh the page.'
            : 'Opening your workspace…'}
        </p>
      </main>
    );
  }

  // Role-gated controls appear only once the role is KNOWN, so the page never
  // offers a member a button that 403s, nor withholds one from an owner while
  // it guesses.
  const isOwner = people?.you.role === 'owner';
  const roleKnown = people !== null;

  return (
    <AppShell title="Settings" current="/app/settings" workspace={workspace}>
      <div className="grid2">
        <div className="panel">
          <div className="panel-h">
            <h2>Workspace</h2>
          </div>
          <div className="setrow">
            <b>Name</b>
            <span className="val">{workspace.name}</span>
          </div>
          <div className="setrow">
            <b>Site</b>
            {isOwner ? (
              <span className="addrow" style={{ marginTop: 0 }}>
                <input
                  className="input"
                  type="text"
                  value={site}
                  aria-label="Your site address"
                  placeholder="yourshop.com"
                  onChange={(e) => setSite(e.target.value)}
                />
                <button
                  type="button"
                  className="btn2"
                  disabled={siteBusy || site.trim() === (siteSaved ?? '')}
                  onClick={() => void saveSite()}
                >
                  Save
                </button>
              </span>
            ) : (
              <span className="val">{siteSaved ?? 'None on file'}</span>
            )}
          </div>
          {siteError ? (
            <div className="setrow">
              {/* A failed write is the product broken — red, never muted
                  (BRAND.md: red = broken). Same for the two below. */}
              <span className="val fail">{siteError}</span>
            </div>
          ) : null}
          <div className="note">{SITE_EXPLAINER}</div>
        </div>

        <div className="panel">
          <div className="panel-h">
            <h2>Server events</h2>
            <span className="sub">your secret key</span>
          </div>
          {newKey ? (
            <div className="panel-b">
              <p style={{ fontSize: 13.5 }}>
                Your new secret key. This is the only time it is shown — copy it into your server
                now. The previous key stopped working a moment ago.
              </p>
              <div className="snippet wrap">{newKey}</div>
            </div>
          ) : null}
          {isOwner ? (
            <div className="panel-b">
              {keyConfirming ? (
                <div className="addrow">
                  <span className="val">
                    Any server still posting with the old key will stop working immediately.
                  </span>
                  <button
                    type="button"
                    className="btn2"
                    disabled={keyBusy}
                    onClick={() => void rotateKey()}
                  >
                    {keyBusy ? 'Issuing…' : 'Yes, issue a new key'}
                  </button>
                  <button type="button" className="btn2" onClick={() => setKeyConfirming(false)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button type="button" className="btn2" onClick={() => setKeyConfirming(true)}>
                  Issue a new secret key
                </button>
              )}
              {keyError ? (
                <p className="fail" style={{ marginTop: 8 }}>
                  {keyError}
                </p>
              ) : null}
            </div>
          ) : null}
          <div className="note">{KEY_EXPLAINER}</div>
        </div>

        {/* CVL-176. The token surface is its own page — it carries a mint
            form, a reveal, a table of live credentials and the published
            endpoint contract, none of which fits a panel, and this page is
            already near the 500-line bound. Every member sees the link: the
            page refuses nothing a read-only seat can reach. */}
        <div className="panel">
          <div className="panel-h">
            <h2>API tokens</h2>
            <span className="sub">read your numbers from a script</span>
          </div>
          <div className="setrow">
            {/* A link, not a `.btn2` — `.cvl-app a:hover` underlines, and a
                button that underlines on hover reads as broken. */}
            <a href="/app/settings/api">Manage API tokens</a>
          </div>
          <div className="note">{API_EXPLAINER}</div>
        </div>

        <div className="panel">
          <div className="panel-h">
            <h2>People</h2>
            <span className="sub">who can see this workspace</span>
          </div>

          {peopleError ? (
            <div className="setrow">
              <span className="val">We could not load the people on this workspace.</span>
            </div>
          ) : null}

          {(people?.members ?? []).map((person) => (
            <div className="setrow" key={person.user_id}>
              <b>{person.user_id === people?.you.user_id ? 'You' : person.email}</b>
              <span className="val">
                {person.user_id === people?.you.user_id ? person.email : null}
              </span>
              <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 10 }}>
                <Chip role={person.role} />
                {isOwner && person.role === 'member' ? (
                  <button
                    type="button"
                    className="btn2"
                    disabled={busy}
                    onClick={() => void remove(person.email)}
                  >
                    Remove
                  </button>
                ) : null}
              </span>
            </div>
          ))}

          {(people?.pending ?? []).map((row) => (
            <div className="setrow" key={row.email}>
              <b>{row.email}</b>
              <span className="val">has not used their link yet</span>
              <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 10 }}>
                <span className="chip mut">Invited</span>
                {isOwner && row.invite_path ? (
                  <CopyInviteLink path={row.invite_path} />
                ) : null}
                {isOwner ? (
                  <button
                    type="button"
                    className="btn2"
                    disabled={busy}
                    onClick={() => void remove(row.email)}
                  >
                    Withdraw
                  </button>
                ) : null}
              </span>
            </div>
          ))}

          {isOwner ? (
            <div className="panel-b">
              <div className="addrow">
                <input
                  className="input"
                  type="email"
                  value={invite}
                  aria-label="Their email address"
                  placeholder="teammate@yourshop.com"
                  onChange={(e) => setInvite(e.target.value)}
                />
                <button
                  type="button"
                  className="btn2"
                  disabled={busy || invite.trim().length === 0}
                  onClick={() => void sendInvite()}
                >
                  Invite
                </button>
              </div>
              {inviteError ? (
                <p className="fail" style={{ marginTop: 8 }}>
                  {inviteError}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="note">
            {!roleKnown ? LOADING_NOTE : isOwner ? INVITE_EXPLAINER : READ_ONLY_NOTE}
          </div>
        </div>

        {/* The depth control appears only once the role is KNOWN, for the
            reason the People panel does: offering an owner's control to a
            member who would be 403'd, even for one frame, is a promise the
            product cannot keep. */}
        <DepthPanel isOwner={roleKnown && isOwner} />

        {/* CVL-199. Below the site settings because it is not one: it is what an
            agent has concluded ABOUT the site, and the only place the owner can
            clear it — no tool and no credential an agent holds can. */}
        <MemoryPanel isOwner={roleKnown && isOwner} />
      </div>
    </AppShell>
  );
}
