import { describe, expect, it } from 'vitest';
import { findTag } from '../lib/install-detect.ts';
import { gtmSnippet, installSnippet, wordpressConnectUrl } from '../lib/snippet.ts';
import { swapSnippet } from '../lib/swap-routes.ts';

/**
 * S11 — TWO LINES, ON PURPOSE, and the detector knows both.
 *
 * `/tracker.js?k=<public key>` is the only address served with the workspace's
 * config baked in (CVL-357); a bare `/tracker.js` is the static, unconfigured
 * file by design.
 *
 * THE INSTALL LINE STAYS BARE AND DEFERRED. It is what every site pastes, so it
 * must never depend on a function being up: the static file is the one address
 * that cannot have a bad morning. A key there would also buy nothing — a swap
 * delivered through a `defer` tag lands after first paint, which
 * `swap-flicker.test.ts` measured as 25 frames of the original copy.
 *
 * THE SWAPS LINE CARRIES THE KEY AND IS NOT DEFERRED. The Swaps room hands it
 * to the owner who wants a swap, and says why.
 */

const KEY = 'pk_' + 'a'.repeat(32);

describe('the two lines', () => {
  it('the install line is the static address, deferred, with no key in it', () => {
    expect(installSnippet(KEY, null)).toBe(
      `<script src="https://convertlyft.example/tracker.js" data-workspace-key="${KEY}" defer></script>`,
    );
  });

  it('the Swaps line carries the key in the address and is not deferred', () => {
    const line = swapSnippet(KEY);
    // G2: one request — /k/<key>/tracker.js is rewritten to the serve route.
    expect(line).toContain(`/k/${KEY}/tracker.js"`);
    expect(line).not.toContain('defer');
  });
});

describe('the Tag Manager version', () => {
  // A Custom HTML tag drops data- attributes from a pasted <script>, and the tracker returns without its key.
  it('carries no attribute on the pasted <script>: the key is set in code, on the element it creates', () => {
    const line = gtmSnippet(KEY, null);
    expect(line.startsWith('<script>(function(){')).toBe(true);
    expect(line.match(/<script/g)).toHaveLength(1);
    expect(line).toContain("s.src='https://convertlyft.example/tracker.js'");
    expect(line).toContain(`s.setAttribute('data-workspace-key','${KEY}')`);
    expect(line).not.toContain('data-autocapture-ecommerce');
    expect(line).not.toContain('\n');
  });

  it('an ecommerce site keeps its autocapture attribute', () => {
    expect(gtmSnippet(KEY, 'ecommerce')).toContain("s.setAttribute('data-autocapture-ecommerce','true')");
  });
});

describe('the WordPress Connect link', () => {
  const at = `/wp-admin/options-general.php?page=convertlyft&convertlyft_key=${KEY}`;

  it('opens the plugin settings page at the root of the saved address, with the public key', () => {
    expect(wordpressConnectUrl('https://shop.example', KEY)).toBe(`https://shop.example${at}`);
    expect(wordpressConnectUrl('https://shop.example/en/pricing?x=1#top', KEY)).toBe(`https://shop.example${at}`);
  });

  it('is absent without a web address to open', () => {
    for (const bad of [null, '', 'shop.example', 'javascript:alert(1)', 'ftp://shop.example', 'https://']) expect(wordpressConnectUrl(bad, KEY)).toBeNull();
  });
});

describe('recognising either line once it is on a page', () => {
  const found = { state: 'present', how: 'element', key: KEY, matchesWorkspace: true };

  it('finds the install line as a real script element carrying our key', () => {
    expect(findTag(`<html><head>${installSnippet(KEY, null)}</head></html>`, KEY)).toEqual(found);
  });

  // Red before S11: the element pattern stopped at `tracker.js"`, so an owner
  // who had pasted the Swaps line was told their tag was only "referenced".
  it('finds the Swaps line as a real script element too', () => {
    expect(findTag(`<html><head>${swapSnippet(KEY)}</head></html>`, KEY)).toEqual(found);
  });
});
