/**
 * DESTINATIONS — the room's reads and its writes (docs/DESIGN.md §10b).
 *
 *   GET  /connect/destinations                 where findings go, and the log
 *   POST /connect/destinations                 add · remove · enable · disable ·
 *                                              set_threshold · test · send
 *                                              (`send` takes `finding_id` OR
 *                                              `stable_key` — see `readFinding`)
 *   GET  /connect/destinations/slack/start     the consent URL, or the blocker
 *   GET  /connect/destinations/slack/channels  the picker, or the blocker
 *
 * THERE IS NO SERVICE-WIDE GATE IN FRONT OF THIS FILE. `X-Owner-Token` is
 * deleted (`docs/DESIGN.md` §7.2) and every route below carries its OWN
 * `requireRole` — the READ at `member`, every WRITE at `owner`. **A NEW ROUTE
 * ADDED HERE WITHOUT THAT CALL IS OPEN**, with nothing behind it. Its refusal
 * cases belong in `tests/destination-authz.test.ts`.
 *
 * WHY EVERY WRITE IS `owner`, INCLUDING THE ONES THAT LOOK HARMLESS. A
 * destination is an outbound channel: adding one sends this workspace's
 * findings — page names, rates, what is broken — to an address somebody chose.
 * `set_threshold` to "everything" turns a colleague's Slack into a firehose,
 * and `disable` stops a workspace being told its site broke while leaving a
 * page that looks perfectly normal. That last one is the same silence
 * `alert-routes.ts` gates on, and it is the reason a read-only member sees the
 * destinations and no switch at all.
 *
 * WHY THE SLACK READS ARE `owner` AND NOT `member`. They are the first two
 * steps of connecting an outbound channel, and `writeAccessFrom` in the app
 * reads a 403 off a gate to decide whether to draw a button. A member allowed
 * to list channels would be a member shown a picker that cannot save.
 *
 * WHY `/connect/...` AND NOT `/destinations` — the same reason every sibling
 * gives: the preview app calls this service cross-origin in dev but SAME-ORIGIN
 * in staging, and `staging/vercel.json` only rewrites `/connect/:path*`. A path
 * outside that prefix is a 404 the moment it leaves a developer's machine.
 *
 * WHAT IS DELIBERATELY ABSENT: any way to edit the message body. §10b keeps it
 * ours in v1 — no template field, no property picker, and no route that could
 * carry one.
 */

import type http from 'node:http';
import type { Authz, RequireRole } from './authz.ts';
import type { PgDriver } from './connections-store.ts';
import type { EnvMap } from './config.ts';
import {
  countDeliveredToday,
  hasBeenDelivered,
  listDestinations,
  removeDestination,
  setDestinationEnabled,
  setDestinationThreshold,
  upsertDestination,
  type DestinationKind,
} from '../../../packages/db/src/destination-store.ts';
import { refusal } from '../../../packages/db/src/members.ts';
import { messageFor } from '../../../packages/db/src/destination-message.ts';
import { DESTINATION_WINDOW_DAYS, MESSAGE_SOURCES, destinationReads, webhookHostOnly } from './destination-page.ts';
import { MAX_NOTIFY_ATTEMPTS } from './error-notify.ts';
import { deliverToDestination } from '../../../packages/db/src/destination-deliver.ts';
import {
  DAILY_CEILING,
  describeThreshold,
  isThreshold,
  routeFinding,
  webhookAccess,
  THRESHOLDS,
  type Threshold,
} from '../../../packages/db/src/destination-rules.ts';
import {
  SAMPLE_FINDING_PAYLOAD,
  buildFindingPayload,
  describeContract,
  type FindingSource,
} from '../../../packages/db/src/destination-payload.ts';
import { getWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { readWebhookUrl, webhookTargetKey } from './destination-webhook.ts';
import { listSlackChannels, slackAuthorizeUrl, slackConfigured } from './destination-slack.ts';
import { createTransports, type TransportDeps } from './destination-transports.ts';

export interface DestinationRouteDeps {
  store: PgDriver;
  env: EnvMap;
  fetchImpl: typeof fetch;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member · 403 member-when-owner-required. */
  requireRole: RequireRole;
  /** Injected only so a test can decide what a hostname resolves to. */
  lookup?: TransportDeps['lookup'];
  /** Injected only by a test; production always dials webhooks via `pinnedFetch`. */
  webhookFetch?: TransportDeps['webhookFetch'];
  /** Injected so a test never sends real mail. */
  sendEmail?: TransportDeps['sendEmail'];
  /** Origin of the dashboard, for the link inside a message. */
  appBaseUrl?: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: readonly DestinationKind[] = ['slack', 'webhook', 'telegram', 'email'];
const MAX_LABEL = 120;
/** Deliberately narrow: enough for `name@host.tld`, nothing clever. An address
 *  we cannot post to fails loudly at send time and is recorded there. */
const EMAIL_RE = /^[^\s@]+@[^\s@.]+\.[^\s@]+$/;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function refuse(res: http.ServerResponse, denied: Extract<Authz, { ok: false }>): true {
  json(res, denied.status, { error: denied.error });
  return true;
}

/** Owner input we refused, with a sentence they can act on. Anything that is
 *  not one of these is ours and must never be reported as their mistake. */
class DestinationInputError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

function readLabel(body: Record<string, unknown> | null, fallback: string): string {
  const raw = text(body?.label);
  if (raw === '') return fallback;
  if (raw.length > MAX_LABEL) {
    throw new DestinationInputError(
      'bad_label',
      'That name is longer than we can store. A few words is plenty — it is only so you recognise it in the list.',
    );
  }
  return raw;
}

function readThreshold(body: Record<string, unknown> | null): Threshold | null {
  const raw = text(body?.severity_threshold);
  if (raw === '') return null;
  if (!isThreshold(raw)) {
    throw new DestinationInputError(
      'bad_threshold',
      'That is not one of the two settings. Choose either only what matters, or everything.',
    );
  }
  return raw;
}

/* ------------------------------------------------------------------------- *
 * building a payload from a stored finding
 * ------------------------------------------------------------------------- */

/**
 * THE COLUMN LIST IS EXPLICIT AND NEVER `select *`.
 *
 * `insights` carries `verdict`, `predicted_metric`, `predicted_direction`,
 * `predicted_delta_pct`, `verify_after`, `verified_at`, `baseline` and
 * `observed` — the removed loop, kept in the row by §3.2 and forbidden in a
 * destination message by §10b. `buildFindingPayload` drops them, and this query
 * is the belt to that braces: what is never read cannot be leaked by a future
 * edit to the builder.
 *
 * `below_floor` IS SELECTED BECAUSE THE COMPOSER CANNOT BE HONEST WITHOUT IT.
 * It is the run's own judgement of its own sample (migration 0112), and it is
 * the only thing that can make a chat message agree with the room. `form.abandon`
 * fires at ten form starts, so a finding that reads "we can't say yet · 4 of 10"
 * in the app went to Slack as "4 of 10 people, 40% — measured". A column that is
 * not selected is a column the composer cannot honour, and this one was not.
 */
const FINDING_COLUMNS = `id, workspace_id, stable_key, rule_id, surface, severity, title, body,
  fix, subject_kind, subject, evidence, evidence_class, metric_name, metric_value,
  denominator, rate, confidence, impact_sessions, impact_value, impact_note,
  below_floor, effort, status, first_seen_at, last_seen_at`;

/**
 * A finding, BY EITHER OF ITS TWO NAMES.
 *
 * `stable_key` IS HOW THE APP NAMES A FINDING, and accepting it is what makes
 * "Send this somewhere" possible at all: `/insights` (`apps/web/live-sql.mjs`)
 * has never sent the row's `id`, so a browser looking at a finding does not
 * have one to send. `board-routes.ts` already addresses findings this way for
 * the same reason, and `insights (workspace_id, stable_key)` is unique
 * (`0110_insight_engine.sql`), so the two names resolve to the same one row.
 *
 * BOTH LOOKUPS ARE SCOPED BY `workspace_id` IN THE `where` CLAUSE. The role
 * gate above is the authorization; this is the second lock, and it is the one
 * that makes a route bug a `finding_not_found` rather than a cross-tenant read.
 */
async function readFinding(
  store: PgDriver,
  workspaceId: string,
  by: { id: string } | { stableKey: string },
): Promise<FindingSource | null> {
  const rows =
    'id' in by
      ? await store.query<FindingSource>(
          `select ${FINDING_COLUMNS} from insights where id = $1 and workspace_id = $2`,
          [by.id, workspaceId],
        )
      : await store.query<FindingSource>(
          `select ${FINDING_COLUMNS} from insights where stable_key = $1 and workspace_id = $2`,
          [by.stableKey, workspaceId],
        );
  return rows[0] ?? null;
}

/* ------------------------------------------------------------------------- *
 * the handler
 * ------------------------------------------------------------------------- */

export async function handleDestinationRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: DestinationRouteDeps,
): Promise<boolean> {
  const { store, env, readJson, workspaceFrom, requireRole } = deps;
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (!path.startsWith('/connect/destinations')) return false;

  const transports = createTransports({
    store,
    env,
    fetchImpl: deps.fetchImpl,
    webhookFetch: deps.webhookFetch,
    lookup: deps.lookup,
    sendEmail: deps.sendEmail,
    appBaseUrl: deps.appBaseUrl ?? null,
  });

  /* ---------------- Slack, up to the credential wall ---------------- */

  if (path === '/connect/destinations/slack/start' && method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await requireRole(req, ws, 'destinations');
    if (!authz.ok) return refuse(res, authz);
    const state = slackConfigured(env);
    // 200 WITH `configured: false`, NOT AN ERROR STATUS. A missing credential
    // is a true and complete answer to "can I connect Slack?", and answering
    // 5xx would make the room render "something went wrong" over a thing that
    // is simply not built yet.
    return (
      json(res, 200, {
        configured: state.configured,
        missing: state.missing,
        reason: state.because,
        url: slackAuthorizeUrl({
          env,
          redirectUri: `${deps.appBaseUrl ?? ''}/connect/destinations/slack/callback`,
          state: '',
        }),
      }),
      true
    );
  }

  if (path === '/connect/destinations/slack/channels' && method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    const authz = await requireRole(req, ws, 'destinations');
    if (!authz.ok) return refuse(res, authz);
    const state = slackConfigured(env);
    if (!state.configured) {
      return json(res, 200, { configured: false, channels: [], reason: state.because }), true;
    }
    const botToken = text(env.SLACK_BOT_TOKEN);
    if (botToken === '') {
      return (
        json(res, 200, {
          configured: true,
          channels: [],
          reason: 'Slack is not connected to this site yet. Connect it and the channels will appear.',
        }),
        true
      );
    }
    const result = await listSlackChannels({ botToken }, deps.fetchImpl);
    return (
      json(res, 200, {
        configured: true,
        channels: result.ok ? result.channels : [],
        reason: result.ok ? null : result.because,
      }),
      true
    );
  }

  if (path !== '/connect/destinations') return false;

  /* ---------------- the read ---------------- */

  if (method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
    // A READ, so `member`. A read-only person may see where their site's
    // findings go — that is a fact about their workspace, and hiding it would
    // make the product less legible without making it safer.
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);

    // The Telegram read runs beside the others now, not after them (audit issue:
    // "runs the Telegram query only after the other four have finished").
    const [reads, plan, telegram] = await Promise.all([
      destinationReads(store, ws, {
        tzOffset: url.searchParams.get('tz_offset'),
        before: url.searchParams.get('before'),
      }),
      getWorkspacePlan(store, ws),
      store.query<{ chat_id: string; linked_by: string | null }>('select chat_id, linked_by from telegram_links where workspace_id = $1 limit 1', [ws]),
    ]);
    const slack = slackConfigured(env);
    // The same check every write runs, asked of this person, so a read-only
    // member is drawn no control the server would refuse.
    const canChange = refusal(authz.membership, 'destinations') === null;

    return (
      json(res, 200, {
        ...reads,
        // A webhook address is a capability (destination-webhook.ts): whoever
        // cannot change the row is shown its host, never the path.
        destinations: canChange ? reads.destinations : reads.destinations.map(webhookHostOnly),
        can_change: canChange,
        // Everything the room needs to draw an honest card for each of the
        // four kinds WITHOUT guessing at any of it.
        capability: {
          webhook: webhookAccess(plan),
          slack: { configured: slack.configured, reason: slack.because },
          telegram: {
            linked: telegram.length > 0,
            // Linked before we recorded who linked it (0338): it asks for a reconnect.
            needs_relink: telegram.some((t) => t.linked_by === null),
            // The bot itself, the same test `/connect/telegram/link` answers with.
            configured: Boolean(env.CVL_TELEGRAM_BOT_TOKEN && env.CVL_TELEGRAM_WEBHOOK_SECRET),
            reason:
              telegram.length > 0
                ? 'This site has a Telegram chat connected.'
                : 'No Telegram chat is connected to this site yet. Connect one in Settings and it can receive your to-dos.',
          },
          email: { available: deps.sendEmail !== undefined },
        },
        rules: {
          daily_ceiling: DAILY_CEILING,
          window_days: DESTINATION_WINDOW_DAYS,
          retry_attempts: MAX_NOTIFY_ATTEMPTS,
          sources: MESSAGE_SOURCES,
          thresholds: THRESHOLDS.map((key) => ({ key, ...describeThreshold(key) })),
        },
        contract: (() => {
          const contract = describeContract();
          // The example message exactly as `messageFor` writes it, so the page
          // shows what arrives rather than a second rendering of it.
          const message = messageFor(contract.sample);
          return { ...contract, sample_message: { text: message.text, lines: message.lines } };
        })(),
      }),
      true
    );
  }

  if (method !== 'POST') return false;

  /* ---------------- the writes ---------------- */

  const body = await readJson(req);
  const ws = workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;

  /**
   * ONE CHECK IN FRONT OF EVERY ACTION, and `owner` for all of them — placed
   * BEFORE the action is read, so an unknown action and a forbidden one are
   * refused identically and nothing about the workspace leaks through the
   * difference.
   */
  const authz = await requireRole(req, ws, 'destinations');
  if (!authz.ok) return refuse(res, authz);

  const action = text(body?.action);
  const destinationId = text(body?.destination_id);
  const idOk = UUID_RE.test(destinationId);

  // Every write answers with the page's own reads (destination-page.ts), in the
  // viewer's zone, so the page that re-reads after a write sees one shape. The
  // log answers its newest page; older pages the page already holds stay.
  const after = () => destinationReads(store, ws, { tzOffset: body?.tz_offset });

  try {
    switch (action) {
      /**
       * ADD. The four kinds differ only in what identifies them, and each
       * derives its own `target_key` so re-adding the same place UPDATES the
       * row rather than creating a second one that would then deliver every
       * finding twice.
       */
      case 'add': {
        const kind = text(body?.kind) as DestinationKind;
        if (!KINDS.includes(kind)) {
          throw new DestinationInputError('bad_kind', 'That is not somewhere we can send your to-dos.');
        }

        let config: Record<string, unknown>;
        let targetKey: string;
        let fallbackLabel: string;

        if (kind === 'webhook') {
          // THE PAID GATE IS CHECKED AT THE POINT OF ADDING, not only at the
          // point of sending. A destination somebody can create and that can
          // never deliver is a button that lies.
          const access = webhookAccess(await getWorkspacePlan(store, ws));
          if (!access.allowed) {
            return json(res, 402, { error: 'plan_required', reason: access.because }), true;
          }
          const read = readWebhookUrl(text(body?.url));
          if (!read.ok) throw new DestinationInputError('bad_url', read.because);
          config = { url: read.url };
          targetKey = webhookTargetKey(read.url);
          fallbackLabel = new URL(read.url).hostname;
        } else if (kind === 'email') {
          const address = text(body?.address);
          if (!EMAIL_RE.test(address)) {
            throw new DestinationInputError(
              'bad_address',
              'That does not look like an email address. Check it and try again.',
            );
          }
          config = { address };
          targetKey = address.toLowerCase();
          fallbackLabel = address;
        } else if (kind === 'slack') {
          const channelId = text(body?.channel_id);
          const channelName = text(body?.channel_name);
          if (channelId === '') {
            throw new DestinationInputError('bad_channel', 'Pick a channel first.');
          }
          config = { channel_id: channelId, channel_name: channelName };
          targetKey = channelId;
          fallbackLabel = channelName === '' ? 'a Slack channel' : `#${channelName}`;
        } else {
          // Telegram carries NO configuration — it means "the chat this
          // workspace already linked" (0124). One link per workspace, so one
          // destination: the target key is a constant and the unique index
          // makes a second one impossible.
          config = {};
          targetKey = 'chat';
          fallbackLabel = 'Telegram';
        }

        const row = await upsertDestination(store, {
          workspaceId: ws,
          kind,
          label: readLabel(body, fallbackLabel),
          config,
          targetKey,
          severityThreshold: readThreshold(body) ?? undefined,
          createdBy: authz.account.userId,
        });
        return json(res, 200, { destination_id: row.id, ...(await after()) }), true;
      }

      case 'enable':
      case 'disable': {
        if (!idOk) return json(res, 400, { error: 'bad_destination' }), true;
        const row = await setDestinationEnabled(store, ws, destinationId, action === 'enable');
        if (!row) return json(res, 404, { error: 'not_found' }), true;
        return json(res, 200, await after()), true;
      }

      case 'set_threshold': {
        if (!idOk) return json(res, 400, { error: 'bad_destination' }), true;
        const threshold = readThreshold(body);
        if (threshold === null) {
          throw new DestinationInputError('bad_threshold', 'Choose one of the two settings.');
        }
        const row = await setDestinationThreshold(store, ws, destinationId, threshold);
        if (!row) return json(res, 404, { error: 'not_found' }), true;
        return json(res, 200, await after()), true;
      }

      case 'remove': {
        if (!idOk) return json(res, 400, { error: 'bad_destination' }), true;
        const gone = await removeDestination(store, ws, destinationId);
        if (!gone) return json(res, 404, { error: 'not_found' }), true;
        return json(res, 200, await after()), true;
      }

      /**
       * SEND TEST. §10b pairs it with the log for a reason: together they are
       * the only way an owner can believe the thing works before it matters.
       *
       * IT SENDS THE PUBLISHED SAMPLE, the same constant the docs page prints,
       * so what a person is told will arrive is what arrives. The payload says
       * `reason: "test"` in its own body, so a receiver can tell a rehearsal
       * from the real thing without reading the words.
       */
      case 'test': {
        if (!idOk) return json(res, 400, { error: 'bad_destination' }), true;
        const row = (await listDestinations(store, ws)).find((d) => d.id === destinationId);
        if (!row) return json(res, 404, { error: 'not_found' }), true;
        const result = await deliverToDestination(store, {
          destination: row,
          payload: SAMPLE_FINDING_PAYLOAD,
          transports,
          // A TEST BYPASSES THE RULE ENTIRELY — including a switched-off
          // destination, which is the state somebody is most likely to be
          // testing their way out of. The transport still applies, so an
          // unreachable address still fails honestly.
          verdict: { send: true, dedupeBucket: null },
          reason: 'test',
        });
        return json(res, 200, { outcome: result.outcome, reason: result.because, ...(await after()) }), true;
      }

      /**
       * "SEND THIS SOMEWHERE" — one finding, chosen by a person looking at it.
       *
       * The noise rules do not apply (see `routeFinding`'s `byHand`), because
       * a person has already made the judgement they exist to make. The
       * switched-off check and the paid gate still do, because neither is a
       * judgement about how interesting the message is.
       */
      case 'send': {
        if (!idOk) return json(res, 400, { error: 'bad_destination' }), true;
        // EITHER NAME, and the row id wins when both are given. See
        // `readFinding` — the app has only ever had the stable key.
        const findingId = text(body?.finding_id);
        const stableKey = text(body?.stable_key);
        const by = UUID_RE.test(findingId)
          ? ({ id: findingId } as const)
          : stableKey !== '' && stableKey.length <= 200
            ? ({ stableKey } as const)
            : null;
        if (by === null) return json(res, 400, { error: 'bad_finding' }), true;

        const row = (await listDestinations(store, ws)).find((d) => d.id === destinationId);
        if (!row) return json(res, 404, { error: 'not_found' }), true;
        const finding = await readFinding(store, ws, by);
        if (!finding) return json(res, 404, { error: 'finding_not_found' }), true;

        const plan = await getWorkspacePlan(store, ws);
        const verdict = routeFinding(
          { stableKey: finding.stable_key, severity: finding.severity, status: finding.status },
          {
            id: row.id,
            kind: row.kind,
            label: row.label,
            enabled: row.enabled,
            severityThreshold: row.severity_threshold,
          },
          {
            alreadyDelivered: false,
            deliveredToday: await countDeliveredToday(store, row.id),
            planAllowsWebhook: webhookAccess(plan).allowed,
          },
          { byHand: true },
        );

        const workspaceRow = await store.query<{ name: string | null }>(
          'select name from workspaces where id = $1',
          [ws],
        );
        const result = await deliverToDestination(store, {
          destination: row,
          payload: buildFindingPayload(finding, {
            workspaceName: workspaceRow[0]?.name ?? null,
            appBaseUrl: deps.appBaseUrl ?? null,
            deliveryId: crypto.randomUUID(),
            sentAt: new Date().toISOString(),
            reason: 'sent_by_hand',
            // Money is only ever in the payload when the owner has said what a
            // conversion is worth, and nothing here says one.
            currency: null,
          }),
          transports,
          verdict,
          reason: 'sent_by_hand',
          findingId: finding.id,
          stableKey: finding.stable_key,
        });
        return json(res, 200, { outcome: result.outcome, reason: result.because, ...(await after()) }), true;
      }

      default:
        return json(res, 404, { error: 'unknown_action' }), true;
    }
  } catch (error) {
    if (error instanceof DestinationInputError) {
      return json(res, 400, { error: error.code, reason: error.message }), true;
    }
    throw error;
  }
}

/** Exported for the room's own use — one definition of the two settings. */
export { DAILY_CEILING, describeThreshold, hasBeenDelivered };
