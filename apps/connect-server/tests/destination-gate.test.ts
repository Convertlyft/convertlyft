import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import {
  FORBIDDEN_PAYLOAD_KEYS,
  validateDestinationPayload,
} from '../../../packages/db/src/destination-payload.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * GATE 8b — A FINDING REACHES A REAL WEBHOOK ENDPOINT.
 *
 * `docs/BUILD-PROMPT.md` Phase 8b: "A finding reaches a real webhook endpoint,
 * the payload validates against the versioned schema, and a deliberately broken
 * destination reports its failure in plain English rather than a status code."
 *
 * WHAT IS REAL HERE, AND IT IS ALMOST ALL OF IT. A real Postgres (pglite, with
 * every migration in `supabase/migrations` applied, 0134 included), the real
 * `createConnectServer` with its real role gate, a real `insights` row, the
 * real route, the real rule engine, the real payload builder, a real TCP
 * connection, and a real `node:http` server on the other end that parses the
 * body it is given.
 *
 * WHAT IS SUBSTITUTED, AND WHY IT HAS TO BE. Exactly two things, both of them
 * the local half of "point this at a receiver on this machine":
 *
 *   DNS. `destinationLookup` is the resolver `destination-webhook.ts` already
 *   injects for this purpose ("Injected only so a test can decide what a
 *   hostname resolves to; the guard itself always runs"). The guard runs on
 *   every attempt below and judges the answer it is given.
 *
 *   THE DIAL. `fetchImpl` is the real `fetch` with the ORIGIN swapped to the
 *   loopback receiver — a hosts-file entry, in code. Method, headers, body,
 *   `redirect: 'manual'`, the abort signal and the response all pass through
 *   untouched.
 *
 * NEITHER CAN BE AVOIDED, because the SSRF guard exists precisely to stop this
 * service posting to loopback (`packages/operator/src/ssrf-guard.ts`), and a
 * request-bin on the public internet would publish a real finding to a third
 * party. Both substitutions are named here rather than hidden, and the guard is
 * separately proven to REFUSE loopback in `destination-webhook.test.ts`.
 *
 * WHAT IS NEVER SENT is the other half of the gate. `insights` carries the
 * removed verify loop — `predicted_metric`, `verify_after`, `verdict`,
 * `baseline`, `observed` and the rest — and the fixture below populates every
 * one of them. §10b: a destination delivers a FINDING, never a PROOF OF
 * OUTCOME. The received document is walked for all ten forbidden keys at every
 * depth, so this gate fails if a future edit to the builder ever lets one out.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let owner: Principal;
let member: Principal;

let service: Server;
let base: string;

/** The receiver. A real HTTP server that keeps what it was handed. */
let receiver: Server;
let receiverBase: string;
const received: { headers: Record<string, string | undefined>; body: string }[] = [];

const post = (body: unknown, headers: Record<string, string>) =>
  fetch(`${base}/connect/destinations`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

const read = async (headers: Record<string, string>) =>
  (await (await fetch(`${base}/connect/destinations?ws=${ws}`, { headers })).json()) as {
    destinations: {
      id: string;
      label: string;
      last_attempt_at: string | null;
      attempts: number;
      delivered: number;
      failed: number;
    }[];
    log: { outcome: string; because: string; status_code: number | null }[];
  };

/** THE HOSTS-FILE SUBSTITUTION. See the module header. */
const dialLocal = (async (target: string | URL | Request, init?: RequestInit) => {
  const asked = new URL(String(target));
  const dialled = new URL(`${asked.pathname}${asked.search}`, receiverBase);
  return globalThis.fetch(dialled, init);
}) as unknown as typeof fetch;

/** A finding with EVERY removed-loop column populated, so the walk below can
 *  actually fail. A gate that has never been seen able to fail is not a gate. */
async function seedFinding(stableKey: string, severity = 'broken'): Promise<void> {
  await driver.exec(
    `insert into insights
       (workspace_id, stable_key, rule_id, lane, subject_kind, subject, surface, severity,
        title, body, fix, evidence, evidence_class, metric_name, metric_value, denominator,
        rate, confidence, impact_sessions, impact_note, effort, status,
        predicted_metric, predicted_direction, predicted_delta_pct, verify_after,
        verdict, verified_at, baseline, observed, score, rank)
     values ($1, $2, 'funnel.step_leak', 'conversion', 'funnel', 'checkout-step-2', 'funnels', $3,
        'Checkout step 2 is losing more people than it was',
        'Four in ten of the people who reach this step leave without finishing.',
        'Open the step and see what people are being asked for before they leave.',
        $4::jsonb, 'measured', 'funnel.step_dropout', 410, 1000,
        0.41, 0.9, 410, 'people who reached the step', 'medium', 'open',
        'checkout_conversion_rate', 'up', 12.5, current_date + 14,
        'improved', now(), '{"rate":0.41}'::jsonb, '{"rate":0.29}'::jsonb, 88, 1)`,
    [
      ws,
      stableKey,
      severity,
      JSON.stringify([
        { name: 'People who reached the step', value: 1000 },
        { name: 'People who left it', value: 410 },
      ]),
    ],
  );
}

/** Every VALUE, at every depth — the counterpart to `keysOf`. */
function valuesOf(value: unknown, into: Set<unknown> = new Set()): Set<unknown> {
  if (Array.isArray(value)) for (const entry of value) valuesOf(entry, into);
  else if (value !== null && typeof value === 'object') {
    for (const inner of Object.values(value)) valuesOf(inner, into);
  } else into.add(value);
  return into;
}

/** Every key, at every depth. */
function keysOf(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) for (const entry of value) keysOf(entry, into);
  else if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      into.add(key);
      keysOf(inner, into);
    }
  }
  return into;
}

beforeAll(async () => {
  receiver = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += String(chunk);
    });
    req.on('end', () => {
      // The receiver decides by PATH, so one server serves both the working
      // address and the deliberately broken one.
      if (req.url?.startsWith('/gone')) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('no such hook');
        return;
      }
      received.push({ headers: { ...req.headers } as Record<string, string>, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  receiverBase = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;

  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('gate', 'https://gate.example')).workspace_id;
  // §10b gates the outgoing webhook as paid, and the gate is checked at ADD
  // time as well as at send time — so a plan has to be on file for any of this
  // to be reachable. `null` is refused with a DIFFERENT sentence, tested below.
  await driver.exec("update workspaces set plan = 'growth' where id = $1", [ws]);

  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');

  service = createConnectServer({
    env: AUTHZ_ENV,
    store: driver,
    fetchImpl: dialLocal,
    destinationFetch: dialLocal,
    destinationLookup: async () => ['93.184.216.34'],
  });
  await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => service.close(resolve));
  await new Promise((resolve) => receiver.close(resolve));
  await db.close();
});

beforeEach(async () => {
  received.length = 0;
  await driver.exec('delete from destination_deliveries where workspace_id = $1', [ws]);
  await driver.exec('delete from destinations where workspace_id = $1', [ws]);
  await driver.exec('delete from insights where workspace_id = $1', [ws]);
});

async function addWebhook(path: string, label: string): Promise<string> {
  const res = await post(
    { ws, action: 'add', kind: 'webhook', url: `https://hooks.gate.example${path}`, label },
    as(owner),
  );
  expect(res.status, 'the fixture add failed, so nothing below tests what it says').toBe(200);
  return ((await res.json()) as { destination_id: string }).destination_id;
}

describe('GATE 8b — a finding reaches a real webhook endpoint', () => {
  it('POSTs the finding to the receiver, and it validates against the versioned contract', async () => {
    const id = await addWebhook('/incoming/8b', 'the gate receiver');
    await seedFinding('funnel:leak:checkout-step-2');

    const res = await post(
      { ws, action: 'send', destination_id: id, stable_key: 'funnel:leak:checkout-step-2' },
      as(owner),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: 'delivered' });

    expect(received, 'nothing arrived at the receiver').toHaveLength(1);
    const arrived = received[0]!;
    const payload: unknown = JSON.parse(arrived.body);

    // THE EVIDENCE, PRINTED. This is what Gate 8b asks to be pasted.
    console.log('--- GATE 8b: received by the local webhook receiver ---');
    console.log('content-type:', arrived.headers['content-type']);
    console.log('user-agent:', arrived.headers['user-agent']);
    console.log('x-convertlyft-payload-version:', arrived.headers['x-convertlyft-payload-version']);
    console.log(JSON.stringify(payload, null, 2));
    console.log('validateDestinationPayload ->', JSON.stringify(validateDestinationPayload(payload)));

    expect(validateDestinationPayload(payload)).toEqual({ ok: true });
    expect(arrived.headers['x-convertlyft-payload-version']).toBe('1');

    /**
     * THE NUMBERS THE DATABASE HELD ACTUALLY ARRIVE.
     *
     * This assertion is here because the first run of this gate proved they did
     * not: every `numeric` column comes back from the driver as a STRING, so
     * `410 of 1000` reached the receiver as `null` — which under this contract
     * means "nobody has said". A payload that validates and carries no figures
     * is a hollow gate, so the figures are pinned. See `num()` in
     * `packages/db/src/destination-payload.ts`.
     */
    const sent = payload as {
      finding: {
        measurement: { value: number; denominator: number; rate: number };
        impact: { sessions: number };
      };
    };
    expect(sent.finding.measurement).toMatchObject({ value: 410, denominator: 1000, rate: 0.41 });
    expect(sent.finding.impact.sessions).toBe(410);
  });

  it('never carries a proof of outcome, on a row where every one of those columns is filled', async () => {
    const id = await addWebhook('/incoming/8b', 'the gate receiver');
    await seedFinding('funnel:leak:checkout-step-2');
    await post(
      { ws, action: 'send', destination_id: id, stable_key: 'funnel:leak:checkout-step-2' },
      as(owner),
    );

    const keys = keysOf(JSON.parse(received[0]!.body));
    for (const banned of FORBIDDEN_PAYLOAD_KEYS) {
      expect(keys.has(banned), `the payload carried "${banned}"`).toBe(false);
    }
    // The words, not only the keys: a future builder could rename a field and
    // still say the forbidden thing.
    //
    // ASKED OF THE PAYLOAD'S VALUES, NOT OF THE RAW BODY, and that is a fix
    // rather than a weakening. `sent_at`, `first_seen_at` and `last_seen_at`
    // are ISO timestamps carrying milliseconds, so a send in the 12th second
    // of any minute with a 5xx millisecond reading puts the literal substring
    // "12.5" in the body with nothing having leaked at all — three chances per
    // body, about one run in two hundred. It came due on CI run 35981293647
    // and turned master red on a docs-only commit. The forbidden figure is a
    // NUMBER in this payload, so asking for it as one is both stricter (it
    // cannot be missed inside a longer numeral) and immune to the clock.
    const sentValues = valuesOf(JSON.parse(received[0]!.body));
    for (const value of sentValues) {
      expect(typeof value === 'string' && value.includes('improved'), 'the payload said "improved"')
        .toBe(false);
    }
    expect(sentValues.has(12.5), 'the payload carried the predicted delta').toBe(false);
  });

  it('reaches the finding by its STABLE KEY, which is the only name the app has for it', async () => {
    const id = await addWebhook('/incoming/8b', 'the gate receiver');
    await seedFinding('funnel:leak:checkout-step-2');
    const res = await post(
      { ws, action: 'send', destination_id: id, stable_key: 'funnel:leak:checkout-step-2' },
      as(owner),
    );
    expect(res.status).toBe(200);
    const sent = JSON.parse(received[0]!.body) as { finding: { key: string } };
    expect(sent.finding.key).toBe('funnel:leak:checkout-step-2');
  });

  it('answers 404 for a stable key this workspace does not have', async () => {
    const id = await addWebhook('/incoming/8b', 'the gate receiver');
    const res = await post(
      { ws, action: 'send', destination_id: id, stable_key: 'nothing:like:this' },
      as(owner),
    );
    expect(res.status).toBe(404);
    expect(received).toHaveLength(0);
  });
});

describe('a deliberately broken destination', () => {
  it('reports its failure in plain English, and never a status code', async () => {
    const id = await addWebhook('/gone/hook', 'the address that has moved');
    await seedFinding('funnel:leak:checkout-step-2');
    const res = await post(
      { ws, action: 'send', destination_id: id, stable_key: 'funnel:leak:checkout-step-2' },
      as(owner),
    );
    const answer = (await res.json()) as { outcome: string; reason: string };

    console.log('--- GATE 8b: a broken destination, in the owner’s words ---');
    console.log(JSON.stringify(answer, null, 2));

    expect(answer.outcome).toBe('failed');
    expect(answer.reason).toContain('hooks.gate.example');
    // NEVER A STATUS CODE. Not "404", not "HTTP 404", and no bare number at all.
    expect(answer.reason).not.toMatch(/\d/);
    // THE PATH IS A CAPABILITY AND MUST NOT SPREAD — the host is named, the
    // path never is.
    expect(answer.reason).not.toContain('/gone');

    const state = await read(as(owner));
    const failure = state.log.find((row) => row.outcome === 'failed');
    expect(failure?.because).toBe(answer.reason);
    // The number is kept where somebody debugging can find it, and only there.
    expect(failure?.status_code).toBe(404);
  });
});

describe('never attempted is not the same fact as attempted and quiet', () => {
  it('a destination nothing has been sent to has a NULL last attempt, not a zero', async () => {
    await addWebhook('/incoming/8b', 'brand new');
    const state = await read(as(owner));
    const row = state.destinations[0]!;
    expect(row.last_attempt_at).toBeNull();
    expect(row.attempts).toBe(0);
  });

  it('a destination the rule held back has an attempt, a skip, and nothing delivered', async () => {
    const id = await addWebhook('/incoming/8b', 'held back');
    // `info` is chatter, and a new destination defaults to "only what matters".
    await seedFinding('seo:note:title-length', 'info');
    // The rule only applies to a MACHINE send, so this drives the same path the
    // engine does rather than the by-hand one.
    await driver.exec(
      `insert into destination_deliveries
         (workspace_id, destination_id, stable_key, reason, outcome, because)
       values ($1, $2, 'seo:note:title-length', 'finding', 'skipped',
         'held back is set to high-impact to-dos only, and this is not one of them.')`,
      [ws, id],
    );
    await driver.exec('update destinations set last_attempt_at = now() where id = $1', [id]);

    const state = await read(as(owner));
    const row = state.destinations[0]!;
    expect(row.last_attempt_at).not.toBeNull();
    expect(row.attempts).toBe(1);
    expect(row.delivered).toBe(0);
    expect(row.failed).toBe(0);
    expect(received).toHaveLength(0);
  });
});

describe('the room reads at member and writes at owner', () => {
  it('a read-only member may see where the findings go', async () => {
    await addWebhook('/incoming/8b', 'the gate receiver');
    const res = await fetch(`${base}/connect/destinations?ws=${ws}`, { headers: as(member) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { destinations: unknown[] };
    expect(body.destinations).toHaveLength(1);
  });

  it('and may change none of it — the room therefore draws no switch for them', async () => {
    const id = await addWebhook('/incoming/8b', 'the gate receiver');
    await seedFinding('funnel:leak:checkout-step-2');
    for (const body of [
      { ws, action: 'disable', destination_id: id },
      { ws, action: 'set_threshold', destination_id: id, severity_threshold: 'everything' },
      { ws, action: 'test', destination_id: id },
      { ws, action: 'send', destination_id: id, stable_key: 'funnel:leak:checkout-step-2' },
      { ws, action: 'remove', destination_id: id },
      { ws, action: 'add', kind: 'email', address: 'someone@example.com', label: 'me' },
    ]) {
      const res = await post(body, as(member));
      expect(res.status, `${String(body.action)} was not refused`).toBe(403);
    }
    expect(received, 'a member made our server post somewhere').toHaveLength(0);
  });
});
