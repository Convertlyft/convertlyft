/**
 * DELIVERY — one attempt, one row, always.
 *
 * The invariant this module exists to hold: **nothing is ever attempted without
 * a record of what happened and why.** Delivered, failed, or held back by the
 * rule — each writes a row carrying a sentence a person can read.
 *
 * That is what makes §10b's "plain-English delivery log" a trust surface rather
 * than a feature. The most valuable row in the table is the SKIP: an owner
 * asking "why did I not hear about this?" is answered from rows rather than
 * from a guess, which is the same argument `alert_checks` (0119) makes for
 * storing evaluations that concluded nothing.
 *
 * THE TRANSPORTS ARE INJECTED, and that is a boundary rather than a convenience.
 * A transport reaches the network, needs an SSRF guard and, for Slack, needs a
 * credential this product does not have. Keeping them out of `packages/db`
 * means the ORCHESTRATION — the ordering, the deduplication and the record — is
 * provable against a real Postgres with no network and no credential at all,
 * which is most of what can go wrong here.
 *
 * A TRANSPORT THAT THROWS IS A FAILURE WITH A SENTENCE. An unhandled rejection
 * inside a delivery loop takes the whole run down and leaves no row for any of
 * the findings after it — turning one broken webhook into a silent evening. The
 * thrown message goes to `detail`, never to `because`: `TypeError: fetch failed`
 * is not something to show a shop owner.
 */

import type { DestinationPayload } from './destination-payload';
import type { RuleVerdict } from './destination-rules';
import {
  hasBeenDelivered,
  recordDelivery,
  type DeliveryOutcome,
  type DeliveryReason,
  type DestinationRow,
  type DestinationStore,
} from './destination-store';

/** What every transport answers. Shaped so the log's three fields — the
 *  sentence, the detail and the code — come straight off it. */
export type TransportResult =
  | { ok: true; statusCode?: number | null }
  | { ok: false; because: string; detail?: string | null; statusCode?: number | null };

export type Transport = (
  destination: DestinationRow,
  payload: DestinationPayload,
) => Promise<TransportResult>;

export interface Transports {
  slack: Transport;
  webhook: Transport;
  telegram: Transport;
  email: Transport;
}

export interface DeliverArgs {
  destination: DestinationRow;
  payload: DestinationPayload;
  transports: Transports;
  /** What `routeFinding` decided. A refusal is delivered as a ROW, not thrown. */
  verdict: RuleVerdict;
  reason: DeliveryReason;
  findingId?: string | null;
  stableKey?: string | null;
}

export interface DeliverResult {
  outcome: DeliveryOutcome;
  because: string;
}

/**
 * Send one payload to one destination, and record the attempt either way.
 *
 * THE ORDER IS DELIBERATE:
 *   1. the rule's refusal, if there is one — recorded, and the network is never
 *      touched;
 *   2. the "already sent" read — this is what stops the second SEND;
 *   3. the transport;
 *   4. the row — and the partial unique index in 0134 is what stops the second
 *      ROW.
 *
 * STEPS 2 AND 4 GUARD DIFFERENT THINGS AND ONLY ONE OF THEM IS ATOMIC. Two
 * genuinely concurrent runs could both pass step 2 and both send, leaving one
 * row. Deliveries are driven from one place today so that race is not
 * reachable, and this sentence is here so the next person adding a second
 * driver knows what they are taking on rather than reading the index as a
 * promise it cannot keep.
 */
export async function deliverToDestination(
  db: DestinationStore,
  args: DeliverArgs,
): Promise<DeliverResult> {
  const { destination, payload, verdict, reason } = args;
  const stableKey = args.stableKey ?? null;

  // 1. The rule said no. A row, with the rule's own words.
  if (!verdict.send) {
    await recordDelivery(db, {
      workspaceId: destination.workspace_id,
      destinationId: destination.id,
      findingId: args.findingId ?? null,
      stableKey,
      reason,
      outcome: 'skipped',
      because: verdict.because,
      skipCode: verdict.code ?? null,
      payloadVersion: payload.version,
    });
    return { outcome: 'skipped', because: verdict.because };
  }

  // 2. Already sent. Not a failure — the mechanism working.
  if (verdict.dedupeBucket !== null && stableKey !== null) {
    if (await hasBeenDelivered(db, destination.id, stableKey, verdict.dedupeBucket)) {
      const because = `This has already gone to ${destination.label}, so it was not sent again.`;
      await recordDelivery(db, {
        workspaceId: destination.workspace_id,
        destinationId: destination.id,
        findingId: args.findingId ?? null,
        stableKey,
        reason,
        outcome: 'skipped',
        because,
        skipCode: 'already_sent',
        payloadVersion: payload.version,
      });
      return { outcome: 'skipped', because };
    }
  }

  // 3. The transport.
  let result: TransportResult;
  try {
    result = await args.transports[destination.kind](destination, payload);
  } catch (cause) {
    result = {
      ok: false,
      because: `Something went wrong at our end while sending to ${destination.label}, so nothing was delivered. This is ours to fix, not yours — it has been recorded.`,
      detail: cause instanceof Error ? `${cause.name}: ${cause.message}`.slice(0, 500) : String(cause).slice(0, 500),
      statusCode: null,
    };
  }

  // 4. The row.
  if (result.ok) {
    const because = `Delivered to ${destination.label}.`;
    const written = await recordDelivery(db, {
      workspaceId: destination.workspace_id,
      destinationId: destination.id,
      findingId: args.findingId ?? null,
      stableKey,
      dedupeBucket: verdict.dedupeBucket,
      reason,
      outcome: 'delivered',
      because,
      statusCode: result.statusCode ?? null,
      payloadVersion: payload.version,
    });
    // The index refused it: somebody else got there first between step 2 and
    // here. The message went, and saying "delivered" twice would be a lie about
    // the count; saying it failed would be a lie about the send.
    if (written === 'already_sent') {
      return {
        outcome: 'skipped',
        because: `This had already gone to ${destination.label} by the time we recorded it.`,
      };
    }
    return { outcome: 'delivered', because };
  }

  await recordDelivery(db, {
    workspaceId: destination.workspace_id,
    destinationId: destination.id,
    findingId: args.findingId ?? null,
    stableKey,
    // NO DEDUPE BUCKET ON A FAILURE. A failed attempt must never block the
    // retry, which is also why the unique index in 0134 is partial on
    // `outcome = 'delivered'`.
    reason,
    outcome: 'failed',
    because: result.because,
    detail: result.detail ?? null,
    statusCode: result.statusCode ?? null,
    payloadVersion: payload.version,
  });
  return { outcome: 'failed', because: result.because };
}
