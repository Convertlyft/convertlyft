import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import type { Transports } from '../../../packages/db/src/destination-deliver';
import { sentLog } from '../../../packages/db/src/destination-log';
import { messageAsText, messageFor } from '../../../packages/db/src/destination-message';
import type { DestinationPayload } from '../../../packages/db/src/destination-payload';
import { upsertDestination } from '../../../packages/db/src/destination-store';
import { createNotification, setPref } from '../../../packages/db/src/notifications';
import { MAX_NOTIFY_ATTEMPTS } from '../lib/error-notify.ts';
import { deliverNotifications } from '../lib/notify-deliver.ts';

/**
 * #7: a bell item goes on to email or Telegram only when its person turned that on for that event, and
 * only through the site's existing Destinations of that kind — the same transports, the same delivery
 * log, the same switch. Claim → deliver → settle on the item (the error-notify.ts pattern): sent once
 * per destination, a failed destination tried again next sweep, given up after MAX_NOTIFY_ATTEMPTS.
 * Transports here record; nothing reaches the network.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
const ANA = '11111111-1111-4111-8111-111111111111';

interface Sent { kind: string; label: string; payload: DestinationPayload }
function recorder(fails: (label: string) => boolean = () => false) {
  const sent: Sent[] = [];
  const send = (kind: string) => async (d: { label: string }, payload: DestinationPayload) => {
    if (fails(d.label)) return { ok: false as const, because: 'Telegram did not answer.', detail: null, statusCode: 502 };
    sent.push({ kind, label: d.label, payload });
    return { ok: true as const, statusCode: 200 };
  };
  const transports: Transports = { webhook: send('webhook'), slack: send('slack'), telegram: send('telegram'), email: send('email') };
  return { sent, deps: { transports, appBaseUrl: 'https://app.example' } };
}

const item = (over: Record<string, unknown> = {}) =>
  createNotification(driver, {
    workspaceId: ws, recipientId: ANA, kind: 'crawl', title: 'Crawl done', detail: '48 pages read.',
    link: `#/seo?view=audit&ws=${ws}`, failed: false, dedupeKey: `crawl:${Math.random()}`, ...over,
  });
const settled = async (id: string) =>
  (await driver.query<{ delivered: boolean; attempts: number }>(
    `select delivered_at is not null as delivered, deliver_attempts as attempts from notifications where id = $1`, [id]))[0]!;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  ws = (await db.createWorkspace('shop-a.example')).workspace_id;
  await driver.exec(`insert into auth.users (id, email) values ($1, 'ana@shop-a.example')`, [ANA]);
  await driver.exec(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`, [ws, ANA]);
  await upsertDestination(driver, { workspaceId: ws, kind: 'telegram', label: 'the team chat', config: {}, targetKey: 'tg', severityThreshold: 'high_impact' });
  await upsertDestination(driver, { workspaceId: ws, kind: 'email', label: 'ops@shop-a.example', config: { address: 'ops@shop-a.example' }, targetKey: 'em', severityThreshold: 'high_impact' });
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await driver.exec(`delete from notifications; delete from notification_prefs; delete from destination_deliveries; update destinations set enabled = true`);
});

describe('what goes where', () => {
  it('in-app only by default: nothing leaves, and the item is settled', async () => {
    const id = (await item())!;
    const { sent, deps } = recorder();
    await deliverNotifications(driver, deps);
    expect(sent).toEqual([]);
    expect((await settled(id)).delivered).toBe(true);
  });

  it('Telegram turned on for this event: the site’s Telegram place gets it once, the email place does not', async () => {
    await setPref(driver, ws, ANA, 'crawl_done', 'telegram', true);
    const id = (await item())!;
    const { sent, deps } = recorder();
    await deliverNotifications(driver, deps);
    await deliverNotifications(driver, deps);
    expect(sent.map((s) => s.kind)).toEqual(['telegram']);
    expect((await settled(id)).delivered).toBe(true);
    // The high-impact setting is about findings a machine raised; this is what the person asked for.
    const text = messageAsText(messageFor(sent[0]!.payload));
    expect(text).toContain('shop-a.example — Crawl done');
    expect(text).toContain('48 pages read.');
    expect(text).toContain(`https://app.example/app#/seo?ws=${ws}`);
    const log = await driver.query<{ outcome: string; reason: string }>(`select outcome, reason from destination_deliveries`);
    expect(log).toEqual([{ outcome: 'delivered', reason: 'finding' }]);
    // "What was sent" names it by the item's own title.
    const { entries } = await sentLog(driver, ws);
    expect(entries[0]!.title).toBe('Crawl done');
  });

  it('a job that did not finish is not sent as broken, and says it did not finish', async () => {
    await setPref(driver, ws, ANA, 'job_failed', 'telegram', true);
    await item({ title: "Crawl didn't finish", detail: "The crawler stopped before the end, so this crawl's results are incomplete.", failed: true });
    const { sent, deps } = recorder();
    await deliverNotifications(driver, deps);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.finding.severity).toBe('info');
    expect(messageFor(sent[0]!.payload).text).toContain("didn't finish");
  });

  it('carries no number the item does not carry', async () => {
    await setPref(driver, ws, ANA, 'crawl_done', 'email', true);
    await item({ detail: 'The results are in Site audit.' });
    const { sent, deps } = recorder();
    await deliverNotifications(driver, deps);
    const text = messageAsText(messageFor(sent[0]!.payload)).replace(/https?:\S+/g, '');
    expect(text).not.toMatch(/\d/);
  });

  it('a place that is switched off is logged as skipped, not sent', async () => {
    await setPref(driver, ws, ANA, 'crawl_done', 'telegram', true);
    await driver.exec(`update destinations set enabled = false where kind = 'telegram'`);
    const id = (await item())!;
    const { sent, deps } = recorder();
    await deliverNotifications(driver, deps);
    expect(sent).toEqual([]);
    expect((await settled(id)).delivered).toBe(true);
    const [row] = await driver.query<{ outcome: string }>(`select outcome from destination_deliveries`);
    expect(row!.outcome).toBe('skipped');
  });

  it('a failed place is tried again next sweep, and given up on after the cap', async () => {
    await setPref(driver, ws, ANA, 'crawl_done', 'telegram', true);
    await setPref(driver, ws, ANA, 'crawl_done', 'email', true);
    const id = (await item())!;
    const flaky = recorder((label) => label === 'the team chat');
    await deliverNotifications(driver, flaky.deps);
    expect(flaky.sent.map((s) => s.kind)).toEqual(['email']);
    expect(await settled(id)).toEqual({ delivered: false, attempts: 1 });
    // Next sweep: only Telegram again — email has its answer.
    const ok = recorder();
    await deliverNotifications(driver, ok.deps);
    expect(ok.sent.map((s) => s.kind)).toEqual(['telegram']);
    expect((await settled(id)).delivered).toBe(true);

    const id2 = (await item({ dedupeKey: 'cap' }))!;
    for (let i = 0; i < MAX_NOTIFY_ATTEMPTS; i += 1) await deliverNotifications(driver, flaky.deps);
    expect(await settled(id2)).toEqual({ delivered: true, attempts: MAX_NOTIFY_ATTEMPTS });
  });

  it('an old item, or one for a person who left the site, is not sent', async () => {
    await setPref(driver, ws, ANA, 'crawl_done', 'telegram', true);
    const old = (await item({ dedupeKey: 'old' }))!;
    await driver.exec(`update notifications set created_at = now() - interval '3 days' where id = $1`, [old]);
    const { sent, deps } = recorder();
    await deliverNotifications(driver, deps);
    expect(sent).toEqual([]);
    await driver.exec(`update workspace_members set removed_at = now() where user_id = $1`, [ANA]);
    await item({ dedupeKey: 'left' });
    await deliverNotifications(driver, deps);
    expect(sent).toEqual([]);
    await driver.exec(`update workspace_members set removed_at = null where user_id = $1`, [ANA]);
  });
});
