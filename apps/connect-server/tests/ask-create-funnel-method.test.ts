import { describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { listFunnels } from '../../../packages/db/src/funnels';
import { ASK_WRITE_ACTIONS } from '../lib/ask-actions.ts';
import { seedSentKeys } from './authz-fixtures.ts';

// PT16: a funnel Ask drafts keeps how the person got in touch. Dropping the
// method would save a plain contact_click step that counts every phone, email
// and WhatsApp tap — under a name that may say "WhatsApp".

describe('cvl_create_funnel carries a contact method', () => {
  it('saves method on the contact_click step', async () => {
    const sdb = await ConvertlyftDb.openInMemory();
    const db = (sdb as unknown as { driver: PgDriver }).driver;
    const ws = (await sdb.createWorkspace('ask method')).workspace_id;
    await seedSentKeys(sdb, db, ws);
    await ASK_WRITE_ACTIONS.cvl_create_funnel!.run(
      { db, workspaceId: ws, scopes: [], principal: { kind: 'ask', name: 'Ask' }, scopedWorkspaceId: null } as never,
      { name: 'WhatsApp from services', steps: [{ event: 'pageview', path: '/services' }, { event: 'contact_click', method: 'whatsapp' }] },
    );
    const saved = (await listFunnels(db, ws)).find((f) => f.name === 'WhatsApp from services')!;
    expect(saved.steps.map((s) => s.method)).toEqual([null, 'whatsapp']);
  });

  it('describes method in its schema', () => {
    const schema = ASK_WRITE_ACTIONS.cvl_create_funnel!.inputSchema as unknown as {
      properties: { steps: { items: { properties: Record<string, { enum?: string[] }> } } };
    };
    expect(schema.properties.steps.items.properties.method?.enum).toEqual(['whatsapp', 'tel', 'mailto', 'sms', 'messenger']);
  });
});
