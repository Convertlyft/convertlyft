/**
 * CVL-388 S29 — what a connected AI app is told when a tool needs a permission
 * it was not given. A connected app gets its credential by signing in, so the
 * fix is to disconnect and connect again with the box ticked, never "mint a
 * token". A permission sign-in can never give says so and points at a token.
 */
import { describe, expect, it } from 'vitest';
import { missingScopeRemedy } from '../lib/oauth/request';

describe('missingScopeRemedy', () => {
  it('a connected app missing an opt-in: disconnect, connect again, tick that box', () => {
    const r = missingScopeRemedy(['seo:write'], { connectedApp: true });
    expect(r).toContain('Disconnect');
    expect(r).toContain('connect it again');
    expect(r).toContain('Also allow SEO changes');
    expect(r).not.toMatch(/mint/i);
  });

  it('a connected app missing a permission sign-in cannot give: a personal access token', () => {
    const r = missingScopeRemedy(['changes:write'], { connectedApp: true });
    expect(r).toContain('cannot be given to a connected app');
    expect(r).toContain('/app/#/developer');
  });

  it('a personal access token keeps the token advice', () => {
    const r = missingScopeRemedy(['seo:write'], { connectedApp: false });
    expect(r).toMatch(/token carrying seo:write/);
    expect(r).toContain('/app/#/developer');
  });
});
