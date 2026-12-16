import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { ToolFailure } from '../lib/registry';
import { whoami, connectionsList } from '../lib/tools/core';

/**
 * THE SECOND CALLER OF THIS CATALOGUE.
 *
 * Ask (apps/connect-server/lib/ask-tools.ts) runs these read tools in-process
 * so an owner's question is answered by the readers the MCP door already has,
 * rather than by a second set that could drift from them. It arrives with a
 * principal that is honestly NOT a personal access token.
 *
 * `principal.ts` refuses to let a caller mint audit rows on a token id it made
 * up, and its argument is that a syntactic id is not an identity. An Ask
 * context carrying a fabricated `tokenId` would be that exact fabrication, so
 * Ask says what it is — and the one tool whose entire answer is about the
 * credential refuses rather than reporting fields nobody ever issued.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;

const askContext = () => ({
  workspaceId: ws,
  scopes: [] as const,
  principal: { kind: 'ask' as const, name: 'Ask' },
  credential: 'ask:owner',
  db: driver,
  scopedWorkspaceId: ws,
  reportZone: 'UTC',
});

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  ws = (await db.createWorkspace('ask principal', 'https://site.example')).workspace_id;
});

afterAll(async () => {
  await db.close();
});

describe('cvl_whoami and a principal that is not a token', () => {
  it('refuses rather than reporting a token id nobody issued', async () => {
    await expect(whoami.run(askContext(), {})).rejects.toBeInstanceOf(ToolFailure);
    await expect(whoami.run(askContext(), {})).rejects.toThrow(/token/i);
  });
});

describe('every other tool is indifferent to which principal called it', () => {
  it('answers the Ask seat from the workspace alone', async () => {
    const result = (await connectionsList.run(askContext(), {})) as { evidence: string };
    expect(result.evidence).toBe('indexed');
  });
});
