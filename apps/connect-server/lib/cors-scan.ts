/**
 * CVL-156 S4 — the fix for `Script error.`
 *
 * The slice is written against a symptom the product cannot see. The tracker
 * DROPS `Script error.` at capture (`tracker.ts:1547` — "opaque cross-origin —
 * no signal"), deliberately and correctly: the browser gives an opaque message
 * with no file, line or stack, so storing it would fill the Errors section with
 * rows nobody can act on. Waiting for the symptom server-side would therefore
 * wait forever.
 *
 * So this detects the CAUSE. `Script error.` happens when a cross-origin script
 * throws and the browser refuses to describe it, which requires two things the
 * site controls: the tag lacks `crossorigin="anonymous"`, and the asset host
 * does not send `Access-Control-Allow-Origin`. The first is visible in the
 * HTML, is the half a PR can fix, and is the half that is nearly always
 * missing.
 *
 * CVL-278 wired TWO of the three exports. `scanRepo` (`lib/reports/repo-scan.ts`)
 * runs `findCorsGaps` over every **HTML** file a connected repository hands the
 * scanner and emits `RSC-09` carrying `corsPatch`'s output; the diff guard's
 * registered `cors-fix` rule accepts `.html` and nothing else, and
 * `repo-scan-run.ts`'s selector had to learn to read HTML for any of it to
 * fire — it did not, and the first version of that wiring was an orphan one
 * layer up. `359-repo-scan-run` now drives the real fetcher end to end.
 *
 * `corsPrBody` WAS the third export and is gone (CVL-288). `repo-scan-loop.ts`
 * builds the pull-request body out of finding summaries, so the body this file
 * wrote was never the body that shipped — and CVL-255's measured hardening was
 * protecting a function nothing called. One body builder per PR path: what that
 * function knew now lives in `scanCorsGaps`'s summary, which is the text a
 * reviewer actually reads, including the sentence saying the attribute is half
 * the fix and the asset host must send the header.
 *
 * Before CVL-278 this whole file had no non-test importer, and two tickets
 * improved it without noticing — CVL-255 hardened the PR body against a
 * page-chosen host, CVL-260 stopped it reporting a gap on schemes a browser
 * never CORS-fetches. That is what an orphan layer costs: real work, on code
 * nothing runs.
 */

import { inert } from './repo-pr.ts';

export interface CorsFinding {
  /** The script URL, as written in the page. */
  src: string;
  /** The host it loads from — always cross-origin relative to the page. */
  host: string;
  /** The exact tag text to replace, so a patch is a literal substitution. */
  tag: string;
}

const SCRIPT_TAG = /<script\b[^>]*\bsrc\s*=\s*("[^"]*"|'[^']*')[^>]*>/gi;

function attrValue(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  if (m) return m[2] ?? m[3] ?? '';
  // Valueless attribute (crossorigin on its own is legal and means anonymous).
  return new RegExp(`\\b${name}\\b`, 'i').test(tag) ? '' : null;
}

/**
 * Cross-origin script tags that carry no `crossorigin` attribute.
 *
 * Same-origin scripts are excluded because they already report real stacks, and
 * a PR touching them would be noise on a page that has no problem.
 */
/**
 * The decision, once: is `rawSrc` on this page a cross-origin script host a
 * browser would CORS-fetch? Returns the host, or null.
 *
 * CVL-289 extracted it because the JSX check in `repo-scan.ts` needs the same
 * answer from an AST node and must not re-derive it — the scheme rule below is
 * CVL-260's and a second copy of it is a second thing to get wrong. The text
 * scan and the AST scan now differ only in how they FIND a tag.
 */
export function corsGapHost(rawSrc: string, pageUrl: string): string | null {
  let pageHost: string;
  try {
    pageHost = new URL(pageUrl).host;
  } catch {
    return null;
  }
  let url: URL;
  try {
    url = new URL(rawSrc, pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.host;
  if (!host || host === pageHost) return null;
  return host;
}

export function findCorsGaps(html: string, pageUrl: string): CorsFinding[] {
  // An unparseable page URL means no finding can be cross-origin against
  // anything — `corsGapHost` returns null for every src, so the loop below
  // yields nothing without a second guard here saying the same thing.
  const out: CorsFinding[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(SCRIPT_TAG)) {
    const tag = match[0];
    const rawSrc = (match[1] ?? '').slice(1, -1);
    if (!rawSrc) continue;

    /**
     * CVL-260 — `crossorigin` governs a CORS FETCH, and a browser performs one
     * only over http and https. On any other scheme the attribute changes
     * nothing a browser does: a `chrome-extension://` script is not fetched
     * from the page's origin at all, and a non-special scheme is not a
     * transport the CORS protocol is defined over. So a finding there is
     * false, `corsPatch` rewrites a tag that needed no rewriting, and the PR
     * body lists a "script changed" that did not need changing — on a surface
     * whose entire value is that a reviewer can trust what it says.
     *
     * `data:` and `blob:` are DECIDED here rather than left to fall out of the
     * test: both parse to an empty host, so the `!host` line below dropped
     * them before this existed and would drop them still. They are excluded
     * for the same reason as the rest — neither is ever CORS-fetched — and
     * the two tests agreeing is not an accident to rely on either way.
     *
     * IT ALSO CLOSES A RENDERING AMBIGUITY ONE FUNCTION DOWN. `corsPrBody`
     * percent-encodes a backtick in a host and justifies that as unambiguous
     * because `%` cannot survive into `.host`. That holds for http and https
     * only: under the WHATWG *opaque host* parser a non-special scheme keeps
     * `%` raw, so `foo://a%60b.test` and a `foo://` src written with a literal
     * backtick are two different hosts that both render `a%60b.test`. Filing
     * that limit was CVL-255's; it is closed at the source rather than in the
     * renderer, because neither host should have been reported at all.
     */
    const host = corsGapHost(rawSrc, pageUrl);
    if (host === null) continue;
    if (attrValue(tag, 'crossorigin') !== null) continue;
    if (seen.has(rawSrc)) continue;
    seen.add(rawSrc);
    out.push({ src: rawSrc, host, tag });
  }
  return out;
}

/**
 * The patch: add `crossorigin="anonymous"` to each tag, by literal substitution.
 *
 * Composed ONLY from the tag text we matched and a fixed attribute string.
 * Nothing a page can say becomes part of the change — CVL-88's rule, applied
 * here rather than deferred: untrusted content can never drive a repo PR, and
 * the cheapest way to guarantee that is for the patch to have no field a page
 * could fill.
 */
export function corsPatch(html: string, findings: CorsFinding[]): string {
  let out = html;
  for (const f of findings) {
    const patched = f.tag.replace(/<script\b/i, '<script crossorigin="anonymous"');
    out = out.split(f.tag).join(patched);
  }
  return out;
}

