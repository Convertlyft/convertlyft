// CVL-461 S8: the MCP tools hand the room chain a flag reader over their own database, so seo_read_crawls reaches a
// brief built through the MCP door (apps/web/tests/s8-read-crawls-doors.test.ts holds the door's other half).
import { describe, expect, it } from 'vitest';
import { provideRoomChain, roomActions } from '../lib/tools/seo-room';

describe('the MCP room chain', () => {
  it('is given a flag reader', () => {
    let deps: Record<string, unknown> | null = null;
    provideRoomChain(((d: Record<string, unknown>) => { deps = d; return {}; }) as never);
    roomActions({ db: { query: async () => [] } } as never, true);
    expect(typeof (deps as Record<string, unknown> | null)?.isFlagOn).toBe('function');
  });
});
