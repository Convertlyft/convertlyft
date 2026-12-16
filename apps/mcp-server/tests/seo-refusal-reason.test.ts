import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { roomRefusal } from '../lib/tools/seo-room';
import { ToolFailure } from '../lib/registry';

/**
 * CVL-388 S2: every SEO refusal says why. The room's own answer `{ _status, error, reason? }`
 * becomes a refusal with `code` (what it is), `reason` (a sentence a person can act on) and
 * `http_status`, on the MCP door and on REST (the bridge carries the detail to both).
 */
describe('a room refusal carries code and reason', () => {
  it('keeps the room\'s own sentence and the rest of its detail', () => {
    const f = roomRefusal({ _status: 429, error: 'cap_reached', reason: 'Search data refreshes tomorrow.' });
    expect(f).toBeInstanceOf(ToolFailure);
    expect(f.message).toBe('Search data refreshes tomorrow.');
    expect(f.detail).toEqual({ code: 'cap_reached', reason: 'Search data refreshes tomorrow.', http_status: 429 });
  });

  it.each([
    [{ _status: 404, error: 'not_found' }, 'not_found'],
    [{ _status: 409, error: 'run_active', runId: 'r1' }, 'run_active'],
    [{ _status: 409, error: 'limit_reached', limit: { credits: 10 } }, 'limit_reached'],
    [{ _status: 400 }, 'refused'],
  ])('a bare %o still says why', (out, code) => {
    const f = roomRefusal(out as never);
    expect(f.detail?.code).toBe(code);
    expect(String(f.detail?.reason)).toMatch(/^[A-Z].{15,}\.$/);
    expect(f.message).toBe(f.detail?.reason);
    if ('runId' in out) expect(f.detail?.runId).toBe('r1');
  });

  it('both the reads and the writes use it', () => {
    const src = readFileSync(path.join(__dirname, '..', 'lib', 'tools', 'seo-room.ts'), 'utf8');
    expect(src.match(/throw roomRefusal\(out\)/g)).toHaveLength(2);
    expect(src).not.toMatch(/new ToolFailure\(String\(out\./);
  });
});

describe('a rate limit says why too', () => {
  const read = (f: string) => readFileSync(path.join(__dirname, '..', '..', '..', '.archive', 'web', 'lib', f), 'utf8');
  it('the quota refusal carries a sentence, and every door that answers 429 with it sends it', () => {
    expect(read('quota.ts')).toMatch(/reason: `Too many calls: the \$\{describe\(breach\)\} is used up\. Wait \$\{breach\.retryAfter\} seconds/);
    for (const [file, n] of [['mcp/transport.ts', 1], ['tool-route.ts', 2], ['crawl-route.ts', 1]] as const) {
      expect(read(file).match(/code: '(quota_exceeded|rate_limited)', reason: (breach|refusal)\.reason/g), file).toHaveLength(n);
    }
  });
});
