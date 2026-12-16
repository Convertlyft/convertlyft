import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDriver, type PgDriver } from '../../../packages/db/src/driver';
import { createWorkspace } from '../../../packages/db/src/seed';
import { syncTodos } from '../../../packages/db/src/todos';
import { pagePng } from '../../mcp-server/tests/heatmap-seed';
import { todoCrop } from '../lib/todo-crop';

/**
 * CVL-388 (owner "name the fix", rage/dead; Pane 3's to-do Evidence): a rage or dead-click to-do's element in context —
 * the page photo cropped around that ONE element's clicks, ringed. Pane 3's conditions: the element is picked once by
 * the tools' identity (element_key + its words); a photo older than the clicks says so; each click is placed by its own
 * screen, and a computer's click is never ringed on a phone's photo. Nothing that qualifies: no picture (null → 204).
 */
let db: PgDriver;
const photo = async () => new Uint8Array(pagePng(1280, 3000));

async function site(name: string) {
  return (await createWorkspace(db as never, name)).workspace_id as string;
}
async function todoOf(ws: string, key: string, insight?: { rule: string; subject: string }) {
  if (insight) {
    await db.exec(`insert into insights (workspace_id, rule_id, stable_key, subject_kind, subject, surface, severity, title, body, score)
      values ($1, $2, $3, 'page', $4, 'friction', 'warn', 'T', 'B', 5)`, [ws, insight.rule, key.slice('insight:'.length), insight.subject]);
  }
  await syncTodos(db, ws, insight ? 'insights' : 'watch', [{ problemKey: key, area: 'conversion', tag: 'fix', title: 't', ref: key, rank: 5 }]);
  return (await db.query<{ id: string }>('select id from todos where workspace_id = $1 and problem_key = $2', [ws, key]))[0]!.id;
}
async function click(ws: string, key: string, el: Record<string, unknown>, spot: Record<string, unknown> | null, path = '/cart') {
  await db.exec(`insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at, properties, is_internal)
    values ($1, gen_random_uuid(), $2, gen_random_uuid(), 's-' || gen_random_uuid(), $3, now() - interval '2 hours', now() - interval '2 hours', $4::jsonb, false)`,
  [ws, key, path, JSON.stringify({ elements: [el], ...(spot ? { spot } : {}) })]);
}
async function shot(ws: string, device: 'desktop' | 'mobile', age = '1 day', path = '/cart') {
  await db.exec(`insert into screenshots (workspace_id, path, device, status, storage_path, viewport_w, viewport_h, captured_at, full_page, page_h)
    values ($1, $2, $3, 'captured', $4, 1280, 800, now() - $5::interval, true, 3000)`, [ws, path, device, `${ws}/${device}${path}.png`, age]);
}

const PAY = { tag: 'button', id: 'pay', classes: ['cta'], text: 'Pay now' };
const HELP = { tag: 'a', id: 'help', classes: ['link'], text: 'Help' };

beforeAll(async () => {
  db = await openDriver({ memory: true });
}, 120_000);
afterAll(async () => { await db.close(); });

describe('the element crop for a rage to-do', () => {
  it('crops the page photo around the top element\'s bursts, names it once, and says the photo predates them', async () => {
    const ws = await site('crop rage');
    const id = await todoOf(ws, 'insight:friction.rage:/cart', { rule: 'friction.rage', subject: '/cart' });
    for (const px of [600, 610, 620]) await click(ws, 'rageclick', PAY, { k: 'x.y', px, py: 900, vw: 1280 });
    await click(ws, 'rageclick', HELP, { k: 'x.z', px: 100, py: 100, vw: 1280 }); // fewer bursts: not this to-do's element
    await shot(ws, 'desktop');
    const crop = await todoCrop(db as never, ws, id, { photo });
    expect(crop).toMatchObject({
      path: '/cart', device: 'desktop', kind: 'rage', element_key: 'button|pay||cta||Pay now', label: 'Pay now',
      photo_before_clicks: true, clicks: 3,
    });
    expect(crop!.image.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(crop!.width).toBeLessThanOrEqual(640);
  });

  // Pane 4 (#1169 PRE-PASS): bursts stored before #1135 name no element (a null key). However many there are, they are
  // never the to-do's element: the crop is the top element that HAS a key.
  it('bursts that name no element never outvote a named element', async () => {
    const ws = await site('crop keyless');
    const id = await todoOf(ws, 'insight:friction.rage:/cart', { rule: 'friction.rage', subject: '/cart' });
    for (const px of [100, 110, 120, 130]) {
      await db.exec(`insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, path, occurred_at, received_at, properties, is_internal)
        values ($1, gen_random_uuid(), 'rageclick', gen_random_uuid(), 's-' || gen_random_uuid(), '/cart', now() - interval '2 hours', now() - interval '2 hours', $2::jsonb, false)`,
      [ws, JSON.stringify({ x: px, y: 100, spot: { k: 'x.q', px, py: 100, vw: 1280 } })]);
    }
    for (const px of [600, 610]) await click(ws, 'rageclick', PAY, { k: 'x.y', px, py: 900, vw: 1280 });
    await shot(ws, 'desktop');
    expect(await todoCrop(db as never, ws, id, { photo })).toMatchObject({ element_key: 'button|pay||cta||Pay now', label: 'Pay now', clicks: 2 });
  });

  it('a computer\'s clicks are never ringed on a phone photo; a tablet\'s are placed on neither', async () => {
    const ws = await site('crop devices');
    const id = await todoOf(ws, 'insight:friction.rage:/cart', { rule: 'friction.rage', subject: '/cart' });
    await click(ws, 'rageclick', PAY, { k: 'x.y', px: 600, py: 900, vw: 1280 });
    await shot(ws, 'mobile'); // only a phone photo
    expect(await todoCrop(db as never, ws, id, { photo })).toBeNull();
    const tablet = await site('crop tablet');
    const tid = await todoOf(tablet, 'insight:friction.rage:/cart', { rule: 'friction.rage', subject: '/cart' });
    await click(tablet, 'rageclick', PAY, { k: 'x.y', px: 400, py: 300, vw: 900 });
    await shot(tablet, 'desktop');
    await shot(tablet, 'mobile');
    expect(await todoCrop(db as never, tablet, tid, { photo })).toBeNull();
  });

  it('nothing to show is nothing shown: no positions, no photo, a stale photo, another to-do, no such to-do', async () => {
    const ws = await site('crop none');
    const id = await todoOf(ws, 'insight:friction.rage:/cart', { rule: 'friction.rage', subject: '/cart' });
    await click(ws, 'rageclick', PAY, null); // heatmaps off for that visit: no spot
    await shot(ws, 'desktop');
    expect(await todoCrop(db as never, ws, id, { photo })).toBeNull();
    await click(ws, 'rageclick', PAY, { k: 'x.y', px: 600, py: 900, vw: 1280 });
    expect(await todoCrop(db as never, ws, id, { photo: async () => 'store down' })).toBeNull();
    await db.exec(`update screenshots set captured_at = now() - interval '60 days' where workspace_id = $1`, [ws]);
    expect(await todoCrop(db as never, ws, id, { photo })).toBeNull();
    const other = await todoOf(ws, 'insight:seo.thin:/blog', { rule: 'seo.thin', subject: '/blog' });
    expect(await todoCrop(db as never, ws, other, { photo })).toBeNull();
    expect(await todoCrop(db as never, ws, '00000000-0000-4000-8000-000000000000', { photo })).toBeUndefined();
  });
});

describe('the element crop for a dead-click watch to-do', () => {
  it('takes the element its words name, and leaves out dead clicks a link answered', async () => {
    const ws = await site('crop dead');
    const id = await todoOf(ws, 'watch:dead_clicks:/cart::Pay now');
    for (const px of [600, 640]) await click(ws, 'dead_click', PAY, { k: 'x.y', px, py: 900, vw: 1280 });
    await click(ws, 'dead_click', { ...HELP, text: 'Pay now', href: '/help' }, { k: 'x.z', px: 50, py: 50, vw: 1280 }); // a link: answered
    await shot(ws, 'desktop');
    const crop = await todoCrop(db as never, ws, id, { photo });
    expect(crop).toMatchObject({ kind: 'dead', label: 'Pay now', element_key: 'button|pay||cta||Pay now', clicks: 2 });
  });
});
