import { describe, expect, it } from 'vitest';
import { Session } from '@shopify/shopify-api';
import { sessionFrom } from '../app/session.server';

/**
 * Sessions are sealed as JSON, so their dates come back as strings. The
 * library calls expires.getTime() on every admin request (Session.isActive),
 * which threw "this.expires.getTime is not a function" on the first reload
 * after install. sessionFrom turns them back into Dates.
 */

describe('sessionFrom', () => {
  it('a stored session with expiring tokens is usable after a JSON round trip', () => {
    const expires = new Date(Date.now() + 3_600_000);
    const refreshTokenExpires = new Date(Date.now() + 30 * 86_400_000);
    const stored = new Session({
      id: 'offline_shop.myshopify.com',
      shop: 'shop.myshopify.com',
      state: 's',
      isOnline: false,
      scope: 'read_themes',
      accessToken: 'token',
      expires,
      refreshToken: 'refresh',
      refreshTokenExpires,
    });
    const payload = JSON.parse(JSON.stringify(stored.toObject()));

    const session = sessionFrom(payload);

    expect(session.expires).toEqual(expires);
    expect(session.refreshTokenExpires).toEqual(refreshTokenExpires);
    expect(session.isActive('read_themes')).toBe(true);
  });

  it('a session without expiry stays without one', () => {
    const payload = JSON.parse(
      JSON.stringify(
        new Session({ id: 'offline_a.myshopify.com', shop: 'a.myshopify.com', state: 's', isOnline: false, accessToken: 't' }).toObject(),
      ),
    );
    expect(sessionFrom(payload).expires).toBeUndefined();
  });
});
