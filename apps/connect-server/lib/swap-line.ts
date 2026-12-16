/**
 * CAN THIS HOMEPAGE SHOW A SWAP? — read off the line it carries (app audit
 * 2026-09-30, 05-grow/swaps; tests/swap-line.test.ts).
 *
 * `in_tag` only says the compile put a swap in the file the site key selects.
 * Whether any visitor ever runs that file is a fact about the HOMEPAGE, and the
 * room used to skip it: every live site loaded the keyless /tracker.js (the
 * unconfigured file — boot.ts runs swaps only when its config starts with "{")
 * and waited for the page, so a swap shown green reached nobody. Two facts:
 *
 *   keyed     the line's address carries `k=` — the served file holds the plan
 *   deferred  `defer`/`async` on the element, or a Next.js <Script> with any
 *             strategy but beforeInteractive (afterInteractive is its default)
 *             — the swap would land after the page has been read
 *
 * THE LINE HANDED BACK IS THE SITE'S OWN, with only those two things changed.
 * The tag reads heatmap and replay switches from its own attributes
 * (tracker.ts), and the Swaps room's own line carries neither — pasting it over
 * [removed when published: a note that named a real site or a private business detail]
 * element, key added to its address, `defer`/`async` taken out, closed. Never a
 * line built on another workspace's tag, and none for a line the site's own
 * code writes (a Next.js <Script>): there is nothing to paste over.
 */
import { TAG_ELEMENT_RE, TAG_REFERENCE_RE } from './install-detect.ts';
import { keyedTrackerSrc } from './snippet.ts';

export interface SwapLineCheck {
  readonly keyed: boolean;
  readonly deferred: boolean;
  /** The line to paste in place of the current one, or null when there is none to hand out. */
  readonly line: string | null;
}

const KEYED_SRC_RE = /\/tracker\.js\?(?:[^"'\\\s>]*&)?k=[A-Za-z0-9_-]+|\/k\/[A-Za-z0-9_-]+\/tracker\.js/i;
/** G2: our own origin, where `/k/<key>/tracker.js` is a rule. */
const OUR_SRC_RE = /^(https:\/\/(?:www\.)?convertlyft\.example)\/(?:k\/[A-Za-z0-9_-]+\/)?tracker\.js(?:\?(.*))?$/i;
const WAIT_ATTR_RE = /\s+(?:defer|async)(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?(?=[\s>/])/gi;
const SRC_RE = /(\bsrc=["'])([^"']*\/tracker\.js(?:\?[^"']*)?)(["'])/i;

const carriesKey = (element: string, key: string): boolean =>
  new RegExp(`data-workspace-key\\s*=\\s*["']${key.replace(/[^A-Za-z0-9_-]/g, '')}["']`).test(element);

/** The address to hand back: on our origin the one-request `/k/<key>/tracker.js`
 *  (G2), any other query kept; a self-hosted copy keeps the `?k=` shape, since
 *  the `/k/` rule exists only on convertlyft.example. */
function keyedSrc(src: string, key: string): string {
  const ours = OUR_SRC_RE.exec(src);
  if (ours) {
    const rest = (ours[2] ?? '').split('&').filter((p) => p !== '' && !/^k=/i.test(p)).join('&');
    return keyedTrackerSrc(key, ours[1]) + (rest ? `?${rest}` : '');
  }
  return KEYED_SRC_RE.test(src) ? src : `${src}${src.includes('?') ? '&' : '?'}k=${key}`;
}

/** This workspace's element with its key in the address and nothing making it wait. */
function compose(element: string, key: string): string {
  const opened = element
    .replace(SRC_RE, (_m, open: string, src: string, close: string) => `${open}${keyedSrc(src, key)}${close}`)
    .replace(WAIT_ATTR_RE, '');
  return `${opened}</script>`;
}

export function readSwapLine(html: string, publicKey: string): SwapLineCheck | null {
  const elements = html.match(TAG_ELEMENT_RE) ?? [];
  if (elements.length > 0) {
    // Ours if it is on the page at all — the same rule `findTag` uses.
    const ours = elements.find((e) => carriesKey(e, publicKey)) ?? null;
    const element = ours ?? elements[0]!;
    const src = SRC_RE.exec(element)?.[2] ?? '';
    const keyed = KEYED_SRC_RE.test(src);
    const deferred = new RegExp(WAIT_ATTR_RE.source, 'i').test(element);
    return { keyed, deferred, line: ours === null ? null : compose(ours, publicKey) };
  }
  if (!TAG_REFERENCE_RE.test(html)) return null;
  // A line the site's own code writes (Next.js <Script>): read from the payload.
  return { keyed: KEYED_SRC_RE.test(html), deferred: !/beforeInteractive/.test(html), line: null };
}
