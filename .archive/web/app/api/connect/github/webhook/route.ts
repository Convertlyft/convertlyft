import { disconnectConnection, findNativeConnections, getDb, setConnectionAsset } from '@convertlyft/db';
import { verifyWebhookSignature } from '../../../../../lib/github-install';

/**
 * POST /api/connect/github/webhook — GitHub telling us the owner changed their
 * mind (CVL-15).
 *
 * NO SESSION, NO COOKIE, NO CSRF GUARD — and none of those would help. This
 * endpoint is called by GitHub's servers, so the only thing that can
 * authenticate it is the signature GitHub puts on the body with the secret set
 * on our App. That check is the whole gate, and it is verified over the RAW
 * body: a re-serialized object is a different byte string, and verifying a
 * parsed-then-restringified body is how a payload that means one thing gets
 * signed as another.
 *
 * UNCONFIGURED ANSWERS 401. A webhook endpoint that accepts unsigned payloads
 * when a variable is missing is an open door that looks shut, and the event
 * below disconnects a customer's integration.
 *
 * TWO EVENTS, both the owner's own action on GitHub:
 *
 *   installation.deleted            they removed the App. The row goes
 *                                   disconnected. THE SNIPPET STAYS INSTALLED
 *                                   — it is a line in their own repository and
 *                                   we never had, or wanted, the power to take
 *                                   it out. The card says that in words.
 *   installation_repositories.removed
 *                                   they took OUR repository out of the
 *                                   installation. The row stays connected and
 *                                   loses its selection, so the vault answers
 *                                   `needs_selection` and nothing is pushed
 *                                   anywhere until a repository is picked
 *                                   again.
 *
 * Anything else is acknowledged and ignored. A 200 on an event we do not act
 * on is correct: GitHub retries a non-2xx, and retrying something we will
 * never handle is noise on both sides.
 */
export async function POST(req: Request): Promise<Response> {
  const raw = await req.text();
  if (!verifyWebhookSignature(raw, req.headers.get('x-hub-signature-256'))) {
    return Response.json({ error: 'bad_signature' }, { status: 401 });
  }

  // THE EVENT, NOT JUST THE ACTION WORD. Round one branched on `action` alone,
  // so a signed `repository` event with `{"action":"deleted"}` — which needs
  // only the Metadata permission every App has — disconnected the customer.
  // So did `milestone.deleted` and `label.deleted`, both carried by the
  // Pull requests permission this App holds. Deleting one unrelated repository
  // would have taken their Convertlyft channel down with it.
  const event = req.headers.get('x-github-event');

  let body: {
    action?: unknown;
    installation?: { id?: unknown };
    repositories_removed?: Array<{ full_name?: unknown }>;
  };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const installationId = body.installation?.id;
  if (typeof installationId !== 'number' && typeof installationId !== 'string') {
    return Response.json({ ok: true, handled: 'no installation named' });
  }

  const db = (await getDb()).rawDriver();
  const rows = await findNativeConnections(db, 'github', String(installationId));
  if (rows.length === 0) return Response.json({ ok: true, handled: 'no connection' });

  if (event === 'installation' && body.action === 'deleted') {
    for (const row of rows) {
      await disconnectConnection(db, row.workspace_id, 'github', row.environment);
    }
    return Response.json({ ok: true, handled: 'disconnected', rows: rows.length });
  }

  if (
    event === 'installation_repositories' &&
    body.action === 'removed' &&
    Array.isArray(body.repositories_removed)
  ) {
    const removed = new Set(
      body.repositories_removed
        .map((repo) => repo?.full_name)
        .filter((name): name is string => typeof name === 'string'),
    );
    let cleared = 0;
    for (const row of rows) {
      // Only when it is THE repository this workspace picked. Another
      // repository leaving an installation is none of our business.
      if (row.asset_ref === null || !removed.has(row.asset_ref)) continue;
      await setConnectionAsset(db, row.workspace_id, 'github', row.environment, '', '');
      cleared += 1;
    }
    return Response.json({ ok: true, handled: 'selection cleared', rows: cleared });
  }

  return Response.json({ ok: true, handled: 'ignored' });
}
