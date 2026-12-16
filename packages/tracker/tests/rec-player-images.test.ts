// @vitest-environment happy-dom
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * R7 (bug-hardening): product images replayed blank. The player sent an <img>'s src through the
 * asset proxy but left its srcset, and a <picture>'s <source srcset>, as recorded. A browser
 * draws a srcset candidate in place of src, so it loaded the raw one: a relative candidate
 * (`/_next/image?...`, `/cdn/shop/...`) resolved against the PLAYER's origin (its CSP drops the
 * recorded <base>), and a site that sends `Cross-Origin-Resource-Policy: same-origin` refuses the
 * sandboxed stage outright. Every srcset candidate now goes through the same proxy as src.
 */

const ROOT = resolve(__dirname, '../../..');
type Node = { id: number; parent: number | null; previous: number | null; tag: string; attributes?: Record<string, string>; hashAlpha: string; hashBeta: string };
type Layout = { markup: (event: unknown, useproxy?: unknown) => void; element: (id: number) => Element | null };
type Helper = new (state: unknown) => Layout;
let LayoutHelper: Helper;

beforeAll(async () => {
  const { playerBuildOptions } = (await import(/* @vite-ignore */ pathToFileURL(resolve(ROOT, 'packages/tracker/build-player.mjs')).href)) as { playerBuildOptions: Record<string, unknown> };
  const { entryPoints: _e, outfile: _o, ...opts } = playerBuildOptions;
  const built = await build({
    ...(opts as object),
    write: false,
    minify: false,
    stdin: {
      contents: "import { LayoutHelper } from '../vendor/clarity-visualize/src/layout'; (window as any).__cvlLayout = LayoutHelper;",
      resolveDir: resolve(ROOT, 'packages/tracker/src'),
      loader: 'ts',
    },
  } as Parameters<typeof build>[0]);
  // eslint-disable-next-line no-new-func
  new Function(built.outputFiles![0]!.text)();
  LayoutHelper = (window as unknown as { __cvlLayout: Helper }).__cvlLayout;
});

const P = 'http://127.0.0.1:4173/api/replay/asset?u=';
const proxyOf = (url: string) => P + encodeURIComponent(url);

function stage(): Layout {
  (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL('http://127.0.0.1:4173/app/rec-player.html');
  document.body.innerHTML = '';
  return new LayoutHelper({ window, options: { useproxy: (url: string) => proxyOf(url) } });
}

function node(id: number, tag: string, attributes: Record<string, string>, parent: number | null = 2): Node {
  return { id, parent, previous: null, tag, attributes, hashAlpha: 'a', hashBeta: 'b' };
}

/** A body (id 2) to hang the recorded nodes on. */
function withBody(layout: Layout, nodes: Node[]): { time: number; event: number; data: Node[] } {
  layout.markup({ time: 0, event: 5, data: [node(2, 'BODY', {}, null)] });
  return { time: 0, event: 5, data: nodes };
}

describe('the replay player proxies every image candidate, not only src', () => {
  it("an <img>'s relative srcset candidates each go through the proxy, descriptors kept", () => {
    const layout = stage();
    layout.markup(withBody(layout, [node(3, 'IMG', { src: '/img/a.jpg', srcset: '/_next/image?url=%2Fa.jpg&w=640&q=75 1x, /_next/image?url=%2Fa.jpg&w=1080&q=75 2x', sizes: '100vw' })]));
    const img = layout.element(3) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(proxyOf('/img/a.jpg'));
    expect(img.getAttribute('srcset')).toBe(`${proxyOf('/_next/image?url=%2Fa.jpg&w=640&q=75')} 1x, ${proxyOf('/_next/image?url=%2Fa.jpg&w=1080&q=75')} 2x`);
  });

  it('a Shopify srcset (protocol-relative, w descriptors, no space after commas) is proxied candidate by candidate', () => {
    const layout = stage();
    const set = '//shop.example/cdn/shop/files/p.jpg?v=1637111732&width=165 165w,//shop.example/cdn/shop/files/p.jpg?v=1637111732&width=360 360w';
    layout.markup(withBody(layout, [node(3, 'IMG', { srcset: set, loading: 'lazy', sizes: '(min-width: 990px) 50vw, 100vw' })]));
    expect((layout.element(3) as HTMLImageElement).getAttribute('srcset')).toBe(
      `${proxyOf('//shop.example/cdn/shop/files/p.jpg?v=1637111732&width=165')} 165w, ${proxyOf('//shop.example/cdn/shop/files/p.jpg?v=1637111732&width=360')} 360w`,
    );
  });

  it('a URL with commas in it (an image CDN transform) stays one candidate', () => {
    const layout = stage();
    layout.markup(withBody(layout, [node(3, 'IMG', { srcset: 'https://res.example/w_300,h_200/a.jpg 300w' })]));
    expect((layout.element(3) as HTMLImageElement).getAttribute('srcset')).toBe(`${proxyOf('https://res.example/w_300,h_200/a.jpg')} 300w`);
  });

  it("a <picture>'s <source srcset> goes through the proxy too", () => {
    const layout = stage();
    layout.markup(withBody(layout, [
      node(3, 'PICTURE', {}),
      node(4, 'SOURCE', { media: '(min-width: 750px)', srcset: '/cdn/shop/files/big.webp 1x' }, 3),
      node(5, 'IMG', { src: '/cdn/shop/files/small.jpg' }, 3),
    ]));
    expect((layout.element(4) as HTMLSourceElement).getAttribute('srcset')).toBe(`${proxyOf('/cdn/shop/files/big.webp')} 1x`);
  });

  it('replaying the same events again (a seek back) does not proxy an image twice', () => {
    const layout = stage();
    const event = withBody(layout, [node(3, 'IMG', { src: '/a.jpg', srcset: '/a.jpg 1x' })]);
    layout.markup(event);
    layout.markup(event);
    const img = layout.element(3) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(proxyOf('/a.jpg'));
    expect(img.getAttribute('srcset')).toBe(`${proxyOf('/a.jpg')} 1x`);
  });
});

describe('the replay player defines recorded custom elements without eval (CVL-473)', () => {
  it("defines the element on the stage window's own HTMLElement, under a CSP that refuses eval", () => {
    // rec-player.html's CSP has no 'unsafe-eval', and the sandboxed stage inherits it: the old
    // window.eval('(class extends HTMLElement ...)') threw on every <x-drawer>, <x-modal>, ...
    const stageWin = {
      customElements: window.customElements,
      HTMLElement: window.HTMLElement,
      document: window.document,
      eval: () => {
        throw new EvalError("Evaluating a string as JavaScript violates the following Content Security Policy directive because 'unsafe-eval' is not an allowed source");
      },
    };
    const layout = new LayoutHelper({ window: stageWin, options: {} }) as unknown as { customElement: (e: unknown) => void };
    layout.customElement({ time: 0, event: 51, data: { name: 'x-drawer-473' } });
    const Defined = window.customElements.get('x-drawer-473');
    expect(Defined).toBeDefined();
    expect(Defined!.prototype instanceof window.HTMLElement).toBe(true);
    expect(document.createElement('x-drawer-473')).toBeInstanceOf(Defined!);
  });
});
