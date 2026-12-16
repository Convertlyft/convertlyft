'use client';

import { useCallback, useEffect, useState } from 'react';
import { PAT_ROUTES, exampleRouteFor, installLine } from '../../../../lib/pat-routes';
import { advertisedScopesFrom } from '../../../../lib/mcp/scopes';

/**
 * API tokens (CVL-176 / S5) — the first customer-visible slice of the public
 * API. Mint with scopes and an expiry, read the plaintext once, watch it get
 * used, kill it in one click.
 *
 * THREE THINGS THIS SURFACE WILL NOT DO.
 *
 * 1. It will not imply the token can be read again. The plaintext appears in
 *    exactly one response and this component holds it in memory until the
 *    page is left. The copy beside it says so in those words, because the
 *    alternative is an owner closing the tab and filing a support request.
 *
 * 2. It will not offer a scope that reaches nothing, and it will not REFUSE one
 *    that reaches something. Whatever remains unoffered is LISTED, disabled,
 *    with that sentence, rather than hidden: an owner who reads the API docs
 *    will see the words and needs to know why they are not here yet.
 *
 *    CVL-308 — "reaches something" means a route OR a tool, and this page used
 *    to mean routes alone. So it showed `changes:write` disabled under
 *    "Nothing accepts them yet" while three deployed MCP tools accepted it, and
 *    an owner following our own RFC 9728 document arrived here to be refused
 *    the scope that document had just advertised. The list is now derived from
 *    the manifest this deployment serves, through the same rule the door uses
 *    (`lib/mcp/scopes`), so the two surfaces cannot disagree again — and
 *    nothing here is a literal, so a scope stops being listed the moment
 *    something requires it.
 *
 * 3. It will not print an example call that would be refused. The line comes
 *    from `exampleRouteFor(scopes)`, so it is a route the new token genuinely
 *    reaches; when the ticked scopes reach nothing, it says so instead.
 *
 * 4. It will not hold its own copy of the MCP address, and it will not tell an
 *    owner whether the transport is answering. CVL-176 shipped both — correctly
 *    at the time, because the transport did not exist — and CVL-180 deploying
 *    made both false with nothing to notice it. The address is read from the
 *    manifest this deployment serves; the liveness sentence is gone rather
 *    than flipped, because "it is answering" is the identical defect facing
 *    the other way on any deployment without the transport.
 */

interface TokenRow {
  id: string;
  name: string;
  token_id: string;
  scopes: string[];
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
}

/** What the routes in this build ask for. Half of the answer; the tools are
 *  the other half and they are read from the manifest below. */
const ROUTE_SCOPES: readonly (readonly string[])[] = PAT_ROUTES.map((route) => route.scopes);

/**
 * The scopes this product can serve today, if the manifest has not answered
 * yet — routes only, which is what this page offered before CVL-308 and is the
 * safe direction to fail in: it under-offers rather than promising reach that
 * does not exist.
 */
const ROUTE_ONLY = [...new Set(PAT_ROUTES.flatMap((route) => route.scopes))].sort();

const EXPIRY_CHOICES = [30, 60, 90, 180, 366];

const NOT_YET = 'These arrive with the write tools. Nothing accepts them yet, so we do not hand them out.';

/** The machine manifest this same deployment serves. The MCP address is read
 *  from it rather than written here — see the `mcpEndpoint` state below. */
const MANIFEST_URL = '/.well-known/convertlyft-capabilities.json';

/** Plain words for `PatRoute.window`. Three different contracts, said as three
 *  different things rather than one blanket promise. */
const RANGE_LABEL: Record<'sealed' | 'from-to' | 'none', string> = {
  sealed: 'from / to, window sealed',
  'from-to': 'from / to',
  none: 'none — all time',
};

function when(iso: string | null): string {
  if (iso === null) return 'Never used';
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2200);
          })
          .catch(() => {
            // Clipboard blocked by the browser — the text is on screen and
            // selectable, which is the fallback that always works.
          });
      }}
    >
      {copied ? 'Copied' : label}
    </button>
  );
}

export default function TokenPanel() {
  const [tokens, setTokens] = useState<TokenRow[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['reports:read', 'sessions:read']);
  const [days, setDays] = useState(90);
  const [busy, setBusy] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ token: string; scopes: string[] } | null>(null);
  // The origin is read in an effect, not at render: this component is a client
  // component but Next still renders it once on the server, where `window`
  // does not exist.
  const [origin, setOrigin] = useState('');

  useEffect(() => setOrigin(window.location.origin), []);

  /**
   * CVL-283. The MCP address is READ, never written here.
   *
   * This panel used to hold the MCP host as a literal, with no path — a POST
   * to the bare host answers 405, and an owner who copied
   * what this page printed — which the copy invited them to do — got a
   * "method not allowed" that names nothing about the missing path segment.
   *
   * The manifest at `MANIFEST_URL` already publishes the endpoint, derived
   * from `canonicalResource()`, which is the same value the transport is
   * mounted at. Reading it means there is one source and this page cannot
   * drift from it — including on a deployment whose `CONVERTLYFT_MCP_HOST`
   * differs, where any literal written here would be wrong from the first day.
   *
   * `null` while it is in flight AND if it fails, and the copy says so. A
   * fallback address would be the third copy arriving through the door marked
   * "resilience", and it would be the same 405 again.
   */
  const [mcpEndpoint, setMcpEndpoint] = useState<string | null>(null);
  /**
   * CVL-308 — which scopes something actually requires, read from the same
   * manifest rather than derived a second time here.
   *
   * `offered` is the checkboxes; `notYet` is the disabled row. Both come from
   * `advertisedScopesFrom`, the one rule the door uses, applied to what THIS
   * deployment publishes: its scope catalogue and the scopes its tools declare.
   * Before this the page derived from routes alone, so `changes:write` was
   * shown disabled under "Nothing accepts them yet" while three deployed tools
   * accepted it.
   */
  const [offered, setOffered] = useState<readonly string[]>(ROUTE_ONLY);
  const [notYet, setNotYet] = useState<readonly string[]>([]);

  useEffect(() => {
    void (async () => {
      const res = await fetch(MANIFEST_URL).catch(() => null);
      if (!res?.ok) return;
      const body = (await res.json().catch(() => null)) as {
        mcp?: { endpoint?: unknown; tools?: unknown };
        scopes?: unknown;
      } | null;
      const endpoint = body?.mcp?.endpoint;
      if (typeof endpoint === 'string' && endpoint.length > 0) setMcpEndpoint(endpoint);

      const catalogue = Array.isArray(body?.scopes)
        ? body.scopes.filter((s): s is string => typeof s === 'string')
        : [];
      if (catalogue.length === 0) return;
      const toolScopes = (Array.isArray(body?.mcp?.tools) ? body.mcp.tools : [])
        .map((tool) =>
          Array.isArray((tool as { scopes?: unknown })?.scopes)
            ? ((tool as { scopes: unknown[] }).scopes.filter(
                (s): s is string => typeof s === 'string',
              ) as readonly string[])
            : ([] as readonly string[]),
        );
      const real = advertisedScopesFrom(catalogue, ROUTE_SCOPES, toolScopes);
      setOffered(real);
      // Listed, disabled, with the sentence — never hidden, and never a
      // literal: whatever stops being unoffered stops appearing here on its own.
      setNotYet(catalogue.filter((scope) => !real.includes(scope)));
    })();
  }, []);

  const load = useCallback(async () => {
    const res = await fetch('/api/tokens').catch(() => null);
    if (!res?.ok) {
      setLoadError(true);
      return;
    }
    setLoadError(false);
    setTokens(((await res.json()) as { tokens: TokenRow[] }).tokens);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function mint(): Promise<void> {
    setBusy(true);
    setMintError(null);
    const res = await fetch('/api/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), scopes, expires_in_days: days }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const body = (await res?.json().catch(() => null)) as { error?: string } | null;
      setMintError(body?.error ?? 'We could not create that token. Try again.');
      return;
    }
    const body = (await res.json()) as { token: string; row: TokenRow };
    setRevealed({ token: body.token, scopes: body.row.scopes });
    setName('');
    await load();
  }

  async function revoke(id: string): Promise<void> {
    setBusy(true);
    const res = await fetch(`/api/tokens/${id}`, { method: 'DELETE' }).catch(() => null);
    setBusy(false);
    if (res?.ok) await load();
  }

  const example = revealed ? exampleRouteFor(revealed.scopes) : null;
  // Seven days back, so the example asks a question with an answer rather than
  // reporting all time. `installLine` puts it in the URL and the sentence
  // beside the block says what it is — the limit in the same breath.
  const from = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const line =
    revealed && example && origin ? installLine(origin, revealed.token, example, from) : null;

  return (
    <div className="stack">
      {revealed ? (
        <div className="card">
          <div className="cardhead">
            <h2>Your new token</h2>
            <span className="badge good">Copy it now</span>
          </div>
          <p className="body">
            This is the only time we can show you this token. We store a fingerprint of it and
            nothing else, so we cannot show it to you again — if you lose it, create another and
            revoke this one.
          </p>
          <div className="snip">{revealed.token}</div>
          <div className="actions">
            <CopyButton text={revealed.token} label="Copy token" />
          </div>
          {line ? (
            <>
              <p className="body">
                Try it — this call works with the token above.{' '}
                {example?.window === 'none' ? (
                  <>
                    This endpoint takes no date range: it answers all time, always.
                  </>
                ) : (
                  <>
                    It asks for the last seven days. <b>Leave <code>from</code> off and you get all
                    time, not today</b> — a weekly check written without it reports lifetime numbers
                    on a green build.
                  </>
                )}
              </p>
              <div className="snip">{line.curl}</div>
              <div className="actions">
                <CopyButton text={line.curl} label="Copy the example" />
              </div>
            </>
          ) : (
            <p className="body">
              The scopes on this token do not reach a single endpoint on their own. Every endpoint
              that needs two scopes needs both — see the table below.
            </p>
          )}
        </div>
      ) : null}

      <div className="card">
        <div className="cardhead">
          <h2>Create a token</h2>
          <span className="sub">for a script, a CI check or an agent</span>
        </div>
        <div className="picker">
          <input
            className="input"
            type="text"
            value={name}
            aria-label="What is this token for"
            placeholder="Nightly CI check"
            onChange={(e) => setName(e.target.value)}
          />
          <div className="optlist">
            {offered.map((scope) => (
              <label className="optrow" key={scope}>
                <input
                  type="checkbox"
                  checked={scopes.includes(scope)}
                  onChange={(e) =>
                    setScopes((current) =>
                      e.target.checked
                        ? [...current, scope]
                        : current.filter((held) => held !== scope),
                    )
                  }
                />{' '}
                {scope}
              </label>
            ))}
            {notYet.length > 0 && (
              <label className="optrow">
                <input type="checkbox" disabled /> {notYet.join(' · ')}
              </label>
            )}
          </div>
          {notYet.length > 0 && <p className="note">{NOT_YET}</p>}
          <div className="actions">
            <label className="sub" htmlFor="cvl-token-expiry">
              Stops working after
            </label>
            <select
              id="cvl-token-expiry"
              className="input"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              {EXPIRY_CHOICES.map((choice) => (
                <option key={choice} value={choice}>
                  {choice} days
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn primary"
              disabled={busy || name.trim().length === 0 || scopes.length === 0}
              onClick={() => void mint()}
            >
              {busy ? 'Creating…' : 'Create token'}
            </button>
          </div>
          {mintError ? <p className="fail">{mintError}</p> : null}
        </div>
      </div>

      <div className="card">
        <div className="cardhead">
          <h2>Your tokens</h2>
        </div>
        {loadError ? (
          <p className="body">We could not load your tokens. Please refresh the page.</p>
        ) : tokens === null ? (
          <p className="loading">Opening your tokens…</p>
        ) : tokens.length === 0 ? (
          <div className="empty">
            <h3>No tokens yet</h3>
            <p>Create one above to read your numbers from a script, a CI check or an agent.</p>
          </div>
        ) : (
          <div className="tablewrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Can read</th>
                  <th>Last used</th>
                  <th>Stops working</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tokens.map((row) => (
                  <tr key={row.id}>
                    <td>
                      {row.name}
                      <span className="reading">{row.token_id}</span>
                    </td>
                    <td>{row.scopes.join(', ')}</td>
                    <td>{when(row.last_used_at)}</td>
                    <td>{when(row.expires_at)}</td>
                    <td>
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => void revoke(row.id)}
                      >
                        Revoke
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="note">
          Revoking stops the token on its very next call. Anything still using it goes quiet
          immediately, so revoke the one you replaced, not the one that is working.
        </p>
      </div>

      <div className="card">
        <div className="cardhead">
          <h2>What a token can read</h2>
          <span className="sub">every endpoint, and the scopes it needs</span>
        </div>
        <div className="tablewrap">
          <table className="table">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>Needs</th>
                <th>Date range</th>
                <th>What it answers</th>
              </tr>
            </thead>
            <tbody>
              {PAT_ROUTES.map((route) => (
                <tr key={route.path}>
                  <td>
                    {route.method} {route.path}
                  </td>
                  <td>{route.scopes.length > 0 ? route.scopes.join(' + ') : 'the original call’s'}</td>
                  <td>{RANGE_LABEL[route.window]}</td>
                  <td>{route.what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="note">
          An endpoint that needs two scopes needs both. The seven report endpoints seal the window
          you asked for, so a follow-up call gets the identical figures; the two funnel endpoints
          take a plain <code>from</code> and <code>to</code>; the rest take no date range at all and
          answer all time. The full contract is in docs/API.md.
        </p>
      </div>

      <div className="card">
        <div className="cardhead">
          <h2>Agent access</h2>
        </div>
        {mcpEndpoint === null ? (
          <p className="body">
            The same tokens open an MCP connection, so an agent can read your numbers without being
            handed a URL for every question. We could not read the address just now — refresh the
            page and it will be here.
          </p>
        ) : (
          <p className="body">
            The same tokens open an MCP connection at <code>{mcpEndpoint}</code>, so an agent can
            read your numbers without being handed a URL for every question. Paste it exactly as it
            is: the path at the end is part of the address, and the host on its own answers nothing.
            If your client asks how to sign in, give it the address and let it follow the pointer the
            server sends back rather than guessing a path.
          </p>
        )}
      </div>
    </div>
  );
}
