import { getToken, type AdapterTransport } from './seo-connectors';
import { pipedreamProxyTransport } from './pipedream';
import { directTransport, type GoogleTransport } from './google-transport';
import type { ConnectProvider } from './connect-channels';

/**
 * CVL-86 s2c (the pipeline's `pull` dep) — the operator's adapter pull,
 * and the place CVL-122's honesty obligation becomes code.
 *
 * A CONNECTOR GAP IS A STATED LIMIT, NEVER EMPTY DATA. The vault's typed
 * statuses split three ways, and the split is the whole point:
 *
 *   needs_reauth / needs_selection / disconnected
 *       → a CANNOT-MEASURE line naming the ONE owner action that fixes it.
 *         The run continues; the report says what it cannot see and why.
 *         (This is the script packs' exit-2 class — the report's own
 *         "we cannot measure this yet", never a zero.)
 *   unavailable (and any transport throw)
 *       → SKIP-AND-RETRY. A vendor outage is OUR problem, not a fact about
 *         the tenant: it must never become a sentence about their data.
 *   token
 *       → pull, and the doc lands under the provider.
 *
 * Nothing here fabricates a row. A provider that could not be read simply
 * has no entry in `docs`.
 */

export type CannotMeasureReason =
  | 'needs_reauth'
  | 'needs_selection'
  | 'disconnected'
  | 'vendor_refused'
  | 'not_implemented';

export interface CannotMeasure {
  provider: ConnectProvider;
  reason: CannotMeasureReason;
  /** Plain words: the one thing the owner does to lift this limit. */
  owner_action: string;
}

export interface OperatorPullResult {
  /** provider → the transport-fed doc the script packs consume. */
  docs: Record<string, unknown>;
  cannot_measure: CannotMeasure[];
  /** Providers to retry later — a transient vendor state, never a claim. */
  retry: ConnectProvider[];
}

/** The owner action per gap — the escalation sentence's shape: exactly one
 *  concrete thing, never "provide more information". */
const OWNER_ACTION: Record<CannotMeasureReason, string> = {
  needs_reauth:
    'Open Channels and press Reconnect — you approve once on the provider’s own screen.',
  needs_selection:
    'Open Channels and choose which one belongs to this site (the card asks which account).',
  disconnected: 'Open Channels and press Connect to let Convertlyft read this channel.',
  // The provider refused the read while our auth was fine — we do NOT know
  // why (a missing scope, an ungranted API, the wrong asset), so we state
  // the limit and ask for the one thing that lets us check, never a fix we
  // cannot justify.
  vendor_refused:
    'We could not read this channel — the provider refused the read. Tell us which Google ' +
    'account approved this connection and we will check what it is allowed to see.',
  // OUR gap, not the provider's, and not the owner's to fix — saying
  // otherwise would hand them a task that cannot lift the limit.
  not_implemented:
    'We do not read this channel yet — nothing for you to do. The report will keep saying so ' +
    'until we do.',
};

/** How one provider's doc is fetched once auth resolves. Injected so the
 *  per-provider query shapes (Ads GAQL, GSC/GA4 clients) stay in their own
 *  modules and this one keeps its single job: the honesty split. */
export type FetchOne = (
  provider: ConnectProvider,
  transport: GoogleTransport,
  assetRef: string,
) => Promise<
  // The client is the only code that sees the vendor's status, so IT names
  // the reason. This module never infers one — a synthesised `needs_reauth`
  // would tell an owner to press Reconnect for a fault Reconnect cannot fix.
  | { ok: true; doc: unknown }
  | { ok: false; retryable: true }
  | { ok: false; reason: CannotMeasureReason }
>;

export async function operatorPull(
  workspaceId: string,
  providers: readonly ConnectProvider[],
  /** Required: an unwired caller must be a compile error, never a silent
   *  forever-retry that no owner and no operator ever sees. */
  fetchOne: FetchOne,
  opts?: { transport?: AdapterTransport },
): Promise<OperatorPullResult> {
  const docs: Record<string, unknown> = {};
  const cannot_measure: CannotMeasure[] = [];
  const retry: ConnectProvider[] = [];

  for (const provider of providers) {
    const tok = await getToken(workspaceId, provider, opts);
    if (tok.status !== 'token') {
      if (tok.status === 'unavailable') {
        // Transient at OUR vendor — says nothing about the tenant.
        retry.push(provider);
      } else {
        cannot_measure.push({
          provider,
          reason: tok.status,
          owner_action: OWNER_ACTION[tok.status],
        });
      }
      continue;
    }

    const transport =
      tok.transport === 'direct'
        ? directTransport(tok.accessToken)
        : pipedreamProxyTransport(workspaceId, tok.accountId);
    try {
      const fetched = await fetchOne(provider, transport, tok.assetRef);
      if (fetched.ok) docs[provider] = fetched.doc;
      else if ('retryable' in fetched) retry.push(provider);
      else
        // The client named the reason; we pass it through untouched.
        cannot_measure.push({
          provider,
          reason: fetched.reason,
          owner_action: OWNER_ACTION[fetched.reason],
        });
    } catch (error) {
      // A throw is treated as a blip (transport errors carry status only) —
      // but it is LOGGED, so a programming fault cannot masquerade as
      // weather forever with no signal anywhere.
      console.error(
        '[operator-pull] fetch threw',
        provider,
        error instanceof Error ? error.message : String(error),
      );
      retry.push(provider);
    }
  }

  return { docs, cannot_measure, retry };
}
