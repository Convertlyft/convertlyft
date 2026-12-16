/**
 * BELL ITEMS → EMAIL AND TELEGRAM, THROUGH THE SITE'S EXISTING DESTINATIONS (#7; migration 0272).
 *
 * NOT A SECOND SYSTEM (adversarial review: "prefs extend Destinations rules, no second system"). An
 * item leaves the app only when its person turned that channel on for that event ("What to send
 * where", the Destinations room), and only to that site's Destinations of the same kind, through the
 * same transports (destination-transports.ts), the same rule (`routeFinding`) and the same delivery
 * log the error notifications use. The rule is asked with `byHand: true`: the threshold, the daily
 * ceiling and the no-double-send bucket exist to stop a MACHINE flooding a channel, and a person who
 * ticked "Telegram" for "Crawl done" has made that decision; a place that is switched off still says
 * so in the log.
 *
 * CLAIM → DELIVER → SETTLE, as error-notify.ts. A sweep claims items with a lease (`deliver_claimed_at`,
 * FOR UPDATE SKIP LOCKED); an item is settled (`delivered_at`) when no destination failed. On a failure
 * only the destinations that have not settled are tried again, next sweep, at most MAX_NOTIFY_ATTEMPTS
 * times. Only items from the last day go out — the first sweep after deploy announces nothing old — and
 * never to a person no longer on the site.
 *
 * THE MESSAGE IS THE ITEM'S OWN WORDS. Title and detail are written by notify-jobs.ts from the job's
 * row; nothing here adds a number. Severity is `info` for a finish AND for a job that did not finish:
 * that failure is ours, not the site's, so it is never sent as "Broken".
 */
import { deliverToDestination } from '../../../packages/db/src/destination-deliver.ts';
import { buildFindingPayload } from '../../../packages/db/src/destination-payload.ts';
import { routeFinding, webhookAccess } from '../../../packages/db/src/destination-rules.ts';
import { listDestinations, type DestinationStore } from '../../../packages/db/src/destination-store.ts';
import { eventFor, outboundChannels, type NotifyKind } from '../../../packages/db/src/notifications.ts';
import { getWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { MAX_NOTIFY_ATTEMPTS, type ErrorNotifyDeps } from './error-notify.ts';

const CLAIM_LEASE = '15 minutes';
const CLAIM_BATCH = 100;

interface ClaimedItem {
  id: string;
  workspace_id: string;
  workspace_name: string | null;
  recipient_id: string;
  kind: NotifyKind;
  title: string;
  detail: string | null;
  failed: boolean;
  created_at: unknown;
  deliver_attempts: number;
}

export interface DeliverTally { delivered: number; skipped: number; failed: number }

const iso = (v: unknown) => new Date(v as string).toISOString();

async function claim(store: DestinationStore): Promise<ClaimedItem[]> {
  const rows = await store.query<Omit<ClaimedItem, 'workspace_name'>>(
    `update notifications n set deliver_claimed_at = now()
      where n.id in (
        select id from notifications
         where delivered_at is null and created_at > now() - interval '1 day'
           and (deliver_claimed_at is null or deliver_claimed_at < now() - interval '${CLAIM_LEASE}')
         order by created_at, id
         limit ${CLAIM_BATCH}
         for update skip locked)
      returning n.id, n.workspace_id, n.recipient_id, n.kind, n.title, n.detail, n.failed, n.created_at, n.deliver_attempts`,
  );
  if (rows.length === 0) return [];
  const names = await store.query<{ id: string; name: string | null }>(
    `select id, name from workspaces where id = any($1::uuid[])`, [[...new Set(rows.map((r) => r.workspace_id))]]);
  const byId = new Map(names.map((w) => [w.id, w.name]));
  return rows
    .map((r) => ({ ...r, workspace_name: byId.get(r.workspace_id) ?? null }))
    .sort((a, b) => iso(a.created_at).localeCompare(iso(b.created_at)) || a.id.localeCompare(b.id));
}

async function stillMember(store: DestinationStore, ws: string, userId: string): Promise<boolean> {
  const rows = await store.query<{ one: number }>(
    `select 1 as one from workspace_members where workspace_id = $1 and user_id = $2 and removed_at is null`, [ws, userId]);
  return rows.length > 0;
}

async function settledFor(store: DestinationStore, ws: string, stableKey: string): Promise<Set<string>> {
  const rows = await store.query<{ destination_id: string }>(
    `select distinct destination_id from destination_deliveries
      where workspace_id = $1 and stable_key = $2 and outcome <> 'failed'`,
    [ws, stableKey],
  );
  return new Set(rows.map((r) => r.destination_id));
}

async function settle(store: DestinationStore, item: ClaimedItem, failed: boolean): Promise<void> {
  if (!failed) {
    await store.exec(`update notifications set delivered_at = now(), deliver_claimed_at = null where id = $1`, [item.id]);
    return;
  }
  const attempts = item.deliver_attempts + 1;
  const giveUp = attempts >= MAX_NOTIFY_ATTEMPTS;
  await store.exec(
    `update notifications set deliver_attempts = $2, deliver_claimed_at = null,
       delivered_at = case when $3::boolean then now() else null end
     where id = $1`,
    [item.id, attempts, giveUp],
  );
  if (giveUp) console.error(`notify: gave up on item ${item.id} after ${attempts} sweeps with a destination failing`);
}

/** One item to every destination of the kinds its person chose. True when any destination failed. */
async function sendItem(store: DestinationStore, deps: ErrorNotifyDeps, item: ClaimedItem, tally: DeliverTally): Promise<boolean> {
  if (!(await stillMember(store, item.workspace_id, item.recipient_id))) return false;
  const event = eventFor(item.kind, item.failed);
  if (!event) return false; // a notice (a funnel's page changed type) stays in the app
  const channels = await outboundChannels(store, item.workspace_id, item.recipient_id, event);
  if (channels.length === 0) return false;
  const destinations = (await listDestinations(store, item.workspace_id)).filter((d) => (channels as string[]).includes(d.kind));
  if (destinations.length === 0) return false;

  const stableKey = `notify:${item.id}`;
  const settled = await settledFor(store, item.workspace_id, stableKey);
  const planAllowsWebhook = webhookAccess(await getWorkspacePlan(store, item.workspace_id)).allowed;
  const at = iso(item.created_at);
  let failed = false;
  for (const d of destinations) {
    if (settled.has(d.id)) continue;
    const verdict = routeFinding(
      { stableKey, severity: 'info', status: 'open' },
      { id: d.id, kind: d.kind, label: d.label, enabled: d.enabled, severityThreshold: d.severity_threshold },
      { alreadyDelivered: false, deliveredToday: 0, planAllowsWebhook },
      { byHand: true },
    );
    const payload = buildFindingPayload(
      {
        id: item.id, workspace_id: item.workspace_id, stable_key: stableKey, rule_id: `notify.${item.kind}`,
        surface: item.kind === 'broken_findings' ? 'tasks' : 'seo', severity: 'info',
        title: item.title, body: item.detail ?? item.title, fix: null,
        subject_kind: 'job', subject: item.kind, evidence: [], evidence_class: null,
        metric_name: null, metric_value: null, denominator: null, rate: null, confidence: null,
        impact_sessions: null, impact_value: null, impact_note: null, below_floor: null,
        effort: 'unknown', status: 'open', first_seen_at: at, last_seen_at: at,
      },
      {
        workspaceName: item.workspace_name, appBaseUrl: deps.appBaseUrl, deliveryId: crypto.randomUUID(),
        sentAt: new Date().toISOString(), reason: 'finding', currency: null,
      },
    );
    const result = await deliverToDestination(store, {
      destination: d, payload, transports: deps.transports, verdict, reason: 'finding', findingId: null, stableKey,
    });
    tally[result.outcome] += 1;
    if (result.outcome === 'failed') failed = true;
  }
  return failed;
}

/** Claim the unsettled items of the last day, send each where its person asked, settle or release each. */
export async function deliverNotifications(store: DestinationStore, deps: ErrorNotifyDeps): Promise<DeliverTally> {
  const tally: DeliverTally = { delivered: 0, skipped: 0, failed: 0 };
  for (const item of await claim(store)) {
    let failed = false;
    try {
      failed = await sendItem(store, deps, item, tally);
    } catch (error) {
      failed = true;
      console.error(`notify: item ${item.id} failed:`, (error as Error).message);
    }
    try {
      await settle(store, item, failed);
    } catch (error) {
      // Left claimed: the lease runs out and a later sweep takes it again.
      console.error(`notify: item ${item.id} could not be settled:`, (error as Error).message);
    }
  }
  return tally;
}
