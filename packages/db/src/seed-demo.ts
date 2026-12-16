import { randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';
import { createWorkspace } from './seed';
import { createAuthUser, addMembership } from './members';
import { findOrCreateVisitor } from './visitors';
import { insertEvent } from './events-store';
import { upsertSession } from './sessions-issues';
import { resolveStage } from './mappings';
import { API_SCOPES, MAX_TOKEN_DAYS, isWriteScope, mintApiToken, type MintedApiToken } from './api-tokens';

/**
 * CVL-177 — a synthetic, read-only workspace an agent can read before its
 * human has an account.
 *
 * Ten sessions, six converted, none carrying a revenue amount: one figure
 * lands `conversion.state: 'ok'` and one lands a real non-`ok` state
 * (`revenue.state: 'no_amount'`), on purpose. Proving the product's own
 * headline behaviour — never a fabricated number, an absence says so — is
 * the eval task, not incidental to it.
 *
 * FIXED, ABSOLUTE DATES, never `now()`-relative: the same rows exist on
 * every machine, forever, which is what makes two reads with the same
 * window handle byte-identical and what makes the committed expected
 * figures in `206-demo-workspace.test.ts` stay true without re-seeding.
 *
 * NEVER RUN AGAINST PRODUCTION FROM HERE. `createAuthUser` writes
 * `auth.users` directly — the local-provider shim `driver.ts`'s `AUTH_SHIM_SQL`
 * stands up for pglite and dev, in place of the table Supabase Auth (GoTrue)
 * owns in production. A production demo account needs a real Supabase Auth
 * user, which is an owner decision (and an INSERT against prod data, which
 * this lane does not make unilaterally either way) — not something this
 * function may do on its own.
 */

export const DEMO_WORKSPACE_NAME = 'Convertlyft Demo';
/**
 * CVL-297 — exported so the digest's unmailable rule can be asserted against
 * the address production actually holds, rather than against a copy of it in a
 * test. `.internal` is reserved (RFC 8375) precisely so this can never be a
 * real inbox; `isUnmailableAddress` is what stops the digest mailing it.
 */
export const DEMO_ACCOUNT_EMAIL = 'demo-seed@convertlyft.internal';

/** Every read scope in the fixed API vocabulary — derived, not duplicated,
 *  so a scope added to `API_SCOPES` later is excluded automatically unless
 *  it is itself a read scope. */
export const DEMO_READ_SCOPES = API_SCOPES.filter((scope) => !isWriteScope(scope));

/** UTC noon on one of three fixed days in the seeded window. */
function seedDay(i: number): string {
  const day = (i % 3) + 1;
  return `2026-01-0${day}T12:00:00.000Z`;
}

export interface DemoSeedResult {
  workspaceId: string;
  funnelId: string;
  purchaseStageId: string;
  minted: MintedApiToken;
}

export async function seedDemoWorkspace(db: PgDriver): Promise<DemoSeedResult> {
  const created = await createWorkspace(db, DEMO_WORKSPACE_NAME);
  const ownerId = randomUUID();
  await createAuthUser(db, ownerId, DEMO_ACCOUNT_EMAIL, null);
  await addMembership(db, created.workspace_id, ownerId, 'owner');

  const stageRows = await db.query<{ id: string }>(
    `select id from stages where funnel_id = $1 and key = 'purchase'`,
    [created.funnel_id],
  );
  const purchaseStageId = stageRows[0]!.id;

  // Ten sessions, each its own visitor, through the same canonical writer
  // production traffic uses (findOrCreateVisitor + insertEvent) — not a
  // second, hand-rolled events_v2 insert that would skip the event_ids
  // dedup ledger and leave visitor_id pointing at a row that doesn't exist.
  // Six carry a purchase event with no `properties.revenue` — converted, but
  // with nothing to show under it, which is exactly the `no_amount` state
  // `reports/kpi` is built to name rather than paper over with a 0.
  for (let i = 0; i < 10; i++) {
    const visitorRowId = await findOrCreateVisitor(db, created.workspace_id, randomUUID());
    const sessionId = randomUUID();
    const at = seedDay(i);

    // CVL-321 — THE STAGE IS RESOLVED, NOT WRITTEN DOWN.
    //
    // This wrote `stageId: null` and hand-looked-up the purchase stage beside
    // it, so the fixture disagreed with the mapping table it was created with:
    // `DEFAULT_MAPPINGS` maps `pageview -> awareness`, and production's other
    // [removed when published: a note that named a real site or a private business detail]
    // every one of them — six purchases with no page view under them, a funnel
    // [removed when published: a note that named a real site or a private business detail]
    // and CVL-277 published a credential for.
    //
    // `resolveStage` is what ingest calls. Using it here is what makes the
    // comment above this loop true of the RESOLUTION as well as the writer.
    const pageviewProps = { session_id: sessionId, path: '/' };
    await insertEvent(db, {
      workspaceId: created.workspace_id,
      funnelId: created.funnel_id,
      eventId: randomUUID(),
      visitorRowId,
      eventKey: 'pageview',
      stageId:
        (await resolveStage(db, created.workspace_id, 'pageview', {
          keyType: 'public',
          properties: pageviewProps,
          occurredAt: at,
        }))?.stageId ?? null,
      occurredAt: at,
      receivedAt: at,
      properties: pageviewProps,
      isInternal: false,
    });

    if (i < 6) {
      const purchaseProps = { session_id: sessionId, path: '/checkout' };
      await insertEvent(db, {
        workspaceId: created.workspace_id,
        funnelId: created.funnel_id,
        eventId: randomUUID(),
        visitorRowId,
        eventKey: 'purchase',
        // Resolved for the same reason, so there is ONE place the fixture
        // learns which stage an event lands on. `purchaseStageId` is still
        // read above and still returned — callers need the id — but it is no
        // longer what decides where an event goes.
        stageId:
          (await resolveStage(db, created.workspace_id, 'purchase', {
            keyType: 'public',
            properties: purchaseProps,
            occurredAt: at,
          }))?.stageId ?? null,
        occurredAt: at,
        receivedAt: at,
        properties: purchaseProps,
        isInternal: false,
      });
    }
    // CVL-388 QA-072: the visit itself, as ingest writes it beside the events. cvl_kpi counts visits from
    // `sessions` (Home's visit), so a demo with events and no sessions rows would answer 0 visits.
    await upsertSession(db, {
      workspaceId: created.workspace_id,
      sessionId,
      visitorRowId,
      at,
      path: '/',
      engagedMs: 0,
      channel: null,
      device: null,
      converted: i < 6,
      crashed: false,
      isVisit: true,
    });
  }

  const minted = await mintApiToken(db, {
    workspaceId: created.workspace_id,
    createdBy: ownerId,
    name: 'Published demo token',
    scopes: DEMO_READ_SCOPES,
    isDemo: true,
    // An expired published token is a dead link everywhere it was pasted;
    // renewing it is an ops task, not a reason to shorten it here.
    expiresInDays: MAX_TOKEN_DAYS,
  });

  return { workspaceId: created.workspace_id, funnelId: created.funnel_id, purchaseStageId, minted };
}
