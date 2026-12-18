/**
 * The proxy origin a parent may hand the replay player (rec-assets.ts assetOriginOk): the app's https origin, or a
 * workbench on this machine over http. Anything else is refused, and the player then loads assets directly.
 */
import { describe, expect, it } from 'vitest';
import { assetOriginOk, proxied } from '../src/rec-assets';

describe('assetOriginOk', () => {
  it('takes an https origin and this machine over http, with or without a port', () => {
    for (const o of ['https://convertlyft.example', 'https://staging.convertlyft.example', 'http://localhost', 'http://localhost:3000', 'http://127.0.0.1:3091']) {
      expect(assetOriginOk(o)).toBe(true);
    }
  });

  it('refuses any other http host, a path, credentials, other schemes and non-strings', () => {
    for (const o of ['http://convertlyft.example', 'http://localhost.evil.com', 'http://127.0.0.1.evil.com', 'http://localhost:3000/x', 'https://a.com/', 'https://u:p@a.com',
      'javascript:alert(1)', 'http://[::1]:3000', 'http://localhost:123456', '', null, undefined, 3]) {
      expect(assetOriginOk(o)).toBe(false);
    }
  });

  it('a workbench origin proxies the recorded page\'s relative addresses through its own /api/replay/asset', () => {
    expect(proxied('/_next/a.css', 'https://shop.example/p', { origin: 'http://localhost:3000', ws: 'w', token: 't' }))
      .toBe('http://localhost:3000/api/replay/asset?ws=w&t=t&u=https%3A%2F%2Fshop.example%2F_next%2Fa.css');
  });
});
