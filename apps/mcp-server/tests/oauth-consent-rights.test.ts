import { describe, expect, it } from 'vitest';
import { isWriteScope, type ApiScope } from '../../../packages/db/src/api-tokens';
import { splitByRole } from '../lib/oauth/consent';

/**
 * TEAM-INVITES Q29, at the consent screen. What an OAuth grant can carry is
 * the same ceiling the resolver enforces at use: a write scope is grantable
 * only when the consenting seat holds the right that scope belongs to. Granting
 * less than that makes a member's own agent unable to do what the member can;
 * granting more makes the screen promise a write the resolver will refuse.
 */
describe('splitByRole — the consent ceiling follows the seat', () => {
  const asked: ApiScope[] = ['reports:read', 'memory:write', 'changes:write'];

  it('grants a member the writes their ticked rights cover, and withholds the rest', () => {
    const split = splitByRole(asked, { role: 'member', rights: ['ai_spend'] }, isWriteScope);
    expect(split.granted).toEqual(['reports:read', 'memory:write']);
    expect(split.withheld).toEqual(['changes:write']);
  });

  it('withholds memory:write (the notes box, CVL-878) from a member without the right to spend', () => {
    expect(splitByRole(asked, { role: 'member', rights: ['experiments'] }, isWriteScope).withheld).toContain('memory:write');
  });

  it('withholds seo:write from a member without the experiments right (#442 A8)', () => {
    const asked: ApiScope[] = ['reports:read', 'seo:write'];
    expect(splitByRole(asked, { role: 'member', rights: ['ai_spend'] }, isWriteScope).withheld).toEqual(['seo:write']);
    expect(splitByRole(asked, { role: 'member', rights: ['experiments'] }, isWriteScope).granted).toEqual(asked);
  });

  it('grants the Owner everything, whatever is ticked', () => {
    const split = splitByRole(asked, { role: 'owner', rights: [] }, isWriteScope);
    expect(split.granted).toEqual(asked);
    expect(split.withheld).toEqual([]);
  });
});
