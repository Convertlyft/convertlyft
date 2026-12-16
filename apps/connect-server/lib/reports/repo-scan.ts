import ts from 'typescript';
import { corsGapHost, corsPatch, findCorsGaps } from '../cors-scan.ts';
import { CRO_AUTOFILL_TOKENS, type CroAutofillToken } from '../diff-guard.ts';
import { inert } from '../repo-pr.ts';
import type { FrameworkInfo, RepoFile } from './repo-framework.ts';

/**
 * CVL-93 seam 4 — AST, not grep.
 *
 * Every check below walks `ts.createSourceFile`'s own parse tree. The
 * measured reason: on this repo, every `canonical` text match is a
 * timestamp or an email field, none is `rel=canonical` — a grep scanner
 * would open findings on its own noise. Patches are TEXT SPLICES at the
 * node's own source position (`getStart()`/`getEnd()`), never a
 * re-serialised tree, so nothing but the declared attribute moves — which
 * is also exactly what `diff-guard`'s masking check verifies independently.
 *
 * Only `.tsx`/`.jsx`/`.js`/`.ts` source is parsed this way. `robots.txt` is
 * plain text (no tag to parse) and is handled separately, as the ticket's
 * own scope says: "prefer... check the Trees API `truncated` flag" is about
 * fetching, and the two Tier-A items that touch it (robots-sitemap) have no
 * AST at all to walk.
 *
 * NOT covered: Shopify Liquid themes (`@shopify/liquid-html-parser`) and raw
 * `.html` files beyond what the TS parser's JSX handling reaches (`parse5`).
 * Neither dependency is installed, and none may be installed under this
 * loop's "never npm install" rule — this is a disclosed scope cut, not a
 * silent gap.
 *
 * Two Tier-B readings, stated because the ticket names them by outcome, not
 * by mechanism: "self-referential canonical" is read as "this route
 * declares no canonical at all" (RSC-07) — describe-only because the exact
 * URL needs the production origin and trailing-slash policy, which a scanner
 * cannot safely assume. "Removing a noindex" is read as "a noindex is
 * present, worth a human look" (RSC-08) — CVL's own `/f/[token]` sets one on
 * purpose, so it is never auto-removed, only surfaced.
 *
 * The viewport rule named in the ticket ("do not ship... on Next.js") is
 * deliberately absent altogether, not built-then-suppressed: App Router
 * injects a correct one by default (`FrameworkInfo.suppliesViewport`), and
 * there is no other framework this scanner supports yet to need it for.
 */

export interface PatchFile {
  path: string;
  content: string;
}

export interface TierAFinding {
  checkId: string;
  ruleId: string;
  path: string;
  url: string;
  patch: PatchFile;
  summary: string;
}

export interface TierBFinding {
  checkId: string;
  path: string;
  url: string;
  summary: string;
}

export interface ScanInput {
  files: readonly RepoFile[];
  framework: FrameworkInfo;
  /* [removed when published: a note that named a real site or a private business detail]
   * finding. Same rule `repo-pr.ts`'s `RepoTarget.siteOrigin` documents. */
  siteOrigin: string;
}

export interface ScanResult {
  tierA: TierAFinding[];
  tierB: TierBFinding[];
}

function scriptKindFor(path: string): ts.ScriptKind | null {
  if (/\.tsx$/i.test(path)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(path)) return ts.ScriptKind.JSX;
  if (/\.ts$/i.test(path)) return ts.ScriptKind.TS;
  if (/\.js$/i.test(path)) return ts.ScriptKind.JS;
  return null;
}

function urlFor(siteOrigin: string, path: string): string {
  return `${siteOrigin.replace(/\/$/, '')}/${path.replace(/^\//, '')}`;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** A JSX intrinsic element's tag name — lowercase first letter, by React's
 * own convention for "this is a real DOM tag, not a component". */
function intrinsicTagName(node: ts.Node): string | null {
  let tagName: ts.JsxTagNameExpression | null = null;
  if (ts.isJsxSelfClosingElement(node)) tagName = node.tagName;
  else if (ts.isJsxOpeningElement(node)) tagName = node.tagName;
  else return null;
  if (!ts.isIdentifier(tagName)) return null;
  const text = tagName.text;
  return /^[a-z]/.test(text) ? text : null;
}

/**
 * CVL-295 — the local names bound to `next/script`'s default export.
 *
 * THE IMPORT IS THE TEST, NOT THE SPELLING, and the criterion says so for a
 * reason that is not pedantry. `Script` is an ordinary identifier: a project
 * may have its own `Script` component that renders anything at all, and
 * `import S from 'next/script'` is equally legal. Matching the name would fire
 * on the first and miss the second — a finding on somebody else's component,
 * and silence on the framework's own, from the same rule.
 *
 * DEFAULT AND NAMESPACE ONLY. `next/script` has one export and it is the
 * default; a named import from it is not the component, so it is not collected.
 * `import * as S from 'next/script'` binds the module, and `<S.default …>` is a
 * qualified tag name — `tagNameOf` reads identifiers only, so that form is not
 * matched and is not claimed to be.
 */
function nextScriptBindings(sourceFile: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const from = statement.moduleSpecifier;
    if (!ts.isStringLiteral(from) || from.text !== 'next/script') continue;
    const clause = statement.importClause;
    if (clause?.name) names.add(clause.name.text);
  }
  return names;
}

/** A JSX tag's own identifier, whatever its case — `script` and `Script` both.
 *  `intrinsicTagName` deliberately refuses the capitalised form because that is
 *  how React tells an element from a component; this is for the one check that
 *  has to see both. */
function tagIdentifier(node: ts.Node): string | null {
  let tagName: ts.JsxTagNameExpression | null = null;
  if (ts.isJsxSelfClosingElement(node)) tagName = node.tagName;
  else if (ts.isJsxOpeningElement(node)) tagName = node.tagName;
  else return null;
  return ts.isIdentifier(tagName) ? tagName.text : null;
}

function attributesOf(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement): ts.JsxAttributes {
  return node.attributes;
}

function findAttr(attrs: ts.JsxAttributes, name: string): ts.JsxAttribute | null {
  for (const p of attrs.properties) {
    if (ts.isJsxAttribute(p) && p.name.getText() === name) return p;
  }
  return null;
}

function stringAttrValue(attr: ts.JsxAttribute | null): string | null {
  if (!attr?.initializer) return null;
  if (ts.isStringLiteral(attr.initializer)) return attr.initializer.text;
  return null;
}

/** Insert `insertion` right after the tag name, before any attributes —
 * position within the tag does not matter to the guard, which masks the
 * whole tag and checks only the one declared attribute changed. */
function spliceAfterTagName(source: string, node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, insertion: string): string {
  const at = node.tagName.end;
  return source.slice(0, at) + insertion + source.slice(at);
}

interface WalkCtx {
  path: string;
  source: string;
  siteOrigin: string;
  framework: FrameworkInfo;
  tierA: TierAFinding[];
  tierB: TierBFinding[];
  /** Whether ANY <link rel=canonical> was seen anywhere in this file, for RSC-07. */
  sawCanonical: boolean;
  /**
   * CVL-151. The two CRO rules are registered for `.tsx`/`.jsx` only, so a
   * finding raised anywhere else is a patch the guard would refuse at delivery
   * — a wasted PR at best, and at worst a lane that looks like it is working.
   * The scanner and the registry agree on the surface here rather than
   * discovering the disagreement one seam later.
   */
  croEligible: boolean;
  /** CVL-295. Local names bound to `next/script`'s default export in THIS file. */
  nextScript: ReadonlySet<string>;
}

function checkImg(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, ctx: WalkCtx): void {
  const attrs = attributesOf(node);
  const hasAlt = findAttr(attrs, 'alt') !== null;
  if (!hasAlt) {
    ctx.tierA.push({
      checkId: 'RSC-01',
      ruleId: 'image-alt',
      path: ctx.path,
      url: urlFor(ctx.siteOrigin, ctx.path),
      patch: { path: ctx.path, content: spliceAfterTagName(ctx.source, node, ' alt=""') },
      summary:
        'the code emits <img> with no alt attribute; patched with alt="" (decorative default — no ' +
        'content-derived description is available without seeing the rendered page)',
    });
  }
  if (ctx.framework.name === 'next') {
    ctx.tierB.push({
      checkId: 'RSC-05',
      path: ctx.path,
      url: urlFor(ctx.siteOrigin, ctx.path),
      summary: 'the code emits a raw <img>; next/image is available in this repo and would add layout/CLS control',
    });
  }
}

function checkHtml(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, ctx: WalkCtx): void {
  const attrs = attributesOf(node);
  if (findAttr(attrs, 'lang') === null) {
    ctx.tierA.push({
      checkId: 'RSC-02',
      ruleId: 'html-lang',
      path: ctx.path,
      url: urlFor(ctx.siteOrigin, ctx.path),
      patch: { path: ctx.path, content: spliceAfterTagName(ctx.source, node, ' lang="en"') },
      summary:
        'the code emits <html> with no lang attribute; patched with lang="en" (the file gave no other ' +
        'signal — correct if the site is not primarily English)',
    });
  }
}

function checkAnchor(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, ctx: WalkCtx): void {
  const href = stringAttrValue(findAttr(attributesOf(node), 'href'));
  if (!href || !href.startsWith('http://')) return;
  const linkHost = hostOf(href);
  const siteHost = hostOf(ctx.siteOrigin);
  if (!linkHost || !siteHost || linkHost !== siteHost) return; // first-party only
  const upgraded = `https://${href.slice('http://'.length)}`;
  const attr = findAttr(attributesOf(node), 'href')!;
  const patched = ctx.source.slice(0, attr.getStart()) + `href="${upgraded}"` + ctx.source.slice(attr.getEnd());
  ctx.tierA.push({
    checkId: 'RSC-03',
    ruleId: 'https-upgrade',
    path: ctx.path,
    url: urlFor(ctx.siteOrigin, ctx.path),
    patch: { path: ctx.path, content: patched },
    // CVL-240 — `href` is a value read out of somebody else's file and this
    // summary becomes the BODY of the pull request a person reads before
    // merging, under our name. Interpolated raw, a newline in it closed the
    // sentence and opened its own heading.
    //
    // TWO INSTRUMENTS, AND NEITHER IS SUFFICIENT ALONE. That is the finding
    // this line cost, so it is written down rather than summarised.
    //
    // The parser first: `new URL(href).href` is the same parser `hostOf` two
    // lines up already used to decide this link is first-party, so display and
    // the security decision read the value the same way. It cannot throw here,
    // because `hostOf(href)` returning a host is proof it parses.
    //
    //   /a%20b   -> /a%20b     preserved  (`encodeURI`, the first attempt,
    //                                      gave /a%2520b — a URL that is not
    //                                      the one in the diff)
    //   /a`b     -> /a%60b     encoded    — in the PATH
    //   /a\nb    -> /ab        dropped    (CR, LF and TAB, every component)
    //
    // `inert` second, and it is not belt-and-braces. WHATWG's *query*
    // percent-encode set is C0 + space + `"` `<` `>` `#` and does NOT include
    // a backtick, though the *path* set does. So `?a=\`` came through the
    // parser intact, closed this code span, and what followed rendered as our
    // own prose plus a clickable link to a domain the scanned file chose.
    // Found by CVL-240's critic driving the real scanner; the path-only test
    // that was supposed to cover this passed throughout, for a reason
    // unrelated to its name.
    //
    // The code span is S5's shape, kept so the two producer fixes read alike.
    summary: `the code emits a first-party http:// link (\`${inert(new URL(href).href)}\`); patched to https://`,
  });
}

function checkScript(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, ctx: WalkCtx): void {
  const attrs = attributesOf(node);
  const hasSrc = findAttr(attrs, 'src') !== null;
  if (!hasSrc) return; // an inline script has no execution order defer/async changes
  const deferred = findAttr(attrs, 'defer') !== null || findAttr(attrs, 'async') !== null;
  const isModule = stringAttrValue(findAttr(attrs, 'type')) === 'module'; // modules defer by default
  if (deferred || isModule) return;
  ctx.tierB.push({
    checkId: 'RSC-06',
    path: ctx.path,
    url: urlFor(ctx.siteOrigin, ctx.path),
    summary: 'the code emits a render-blocking <script src>; adding defer changes execution order, so this is a suggestion only',
  });
}

/**
 * CVL-289 / RSC-09 in JSX — the half CVL-278 could not ship.
 *
 * That ticket wired the CORS check for `.html` only, and said why: the text
 * matcher would also match a commented-out or string-literal tag over `.tsx`,
 * React spells the attribute `crossOrigin`, and the diff guard's `cors-fix`
 * rule accepted `.html` and nothing else. All three are answered here rather
 * than routed around:
 *
 *   the match     is the AST, so a tag inside a comment or a string is not a
 *                 tag at all — the reason every other JSX check here is
 *                 AST-based
 *   the spelling  is `crossOrigin`, which is what React renders; the guard's
 *                 attribute regex is case-insensitive and accepts both
 *   the guard     `cors-fix` now lists the JSX paths, one line, in the file
 *                 whose whole job is to refuse a patch nobody declared
 *
 * THE DECISION IS NOT RE-DERIVED. `corsGapHost` is `findCorsGaps`' own scheme
 * and cross-origin rule (CVL-260's), extracted so the AST path and the text
 * path cannot disagree about what a gap is. Only the finding of a tag differs.
 *
 * A `src` that is an EXPRESSION is skipped, and that is a real answer rather
 * than an omission: `<script src={cdn}/>` names a host this scanner cannot
 * resolve, and a finding whose host is a guess is worse than no finding on the
 * one surface whose value is that a reviewer can trust what it says.
 */
function checkScriptCors(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, ctx: WalkCtx): void {
  const attrs = attributesOf(node);
  /**
   * CVL-298 — a spread is skipped, for the same reason an expression `src` is.
   *
   * `<script {...props} src="https://cdn.other.test/a.js" />`. `props` may
   * already carry `crossOrigin`; the value is another module's and `findAttr`
   * only reads `ts.isJsxAttribute`, so this scanner cannot know. Worse than not
   * knowing: `spliceAfterTagName` inserts immediately after the tag name, which
   * is BEFORE the spread, and in JSX the later property wins — so the patch is
   * silently overridden while the pull request still says it changed something.
   * That is the harm CVL-260 removed for `chrome-extension://`, arriving from
   * the other side: a human asked to merge an edit to their file on the
   * strength of a sentence that is false.
   *
   * Skipping fails CLOSED and is this module's own established answer, three
   * lines above: a tag whose value we cannot read produces no finding, because
   * a finding a reviewer cannot trust is worth less than none.
   */
  if (attrs.properties.some(ts.isJsxSpreadAttribute)) return;
  const src = stringAttrValue(findAttr(attrs, 'src'));
  if (!src) return;
  // Both spellings: React's `crossOrigin` and the HTML one, which renders with
  // a warning but is still an author saying the attribute is there.
  if (findAttr(attrs, 'crossOrigin') !== null || findAttr(attrs, 'crossorigin') !== null) return;
  const url = urlFor(ctx.siteOrigin, ctx.path);
  const host = corsGapHost(src, url);
  if (host === null) return;

  ctx.tierA.push({
    checkId: 'RSC-09',
    ruleId: 'cors-fix',
    path: ctx.path,
    url,
    patch: { path: ctx.path, content: spliceAfterTagName(ctx.source, node, ' crossOrigin="anonymous"') },
    summary: corsSummary([host], 'code'),
  });
}

function checkLink(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, ctx: WalkCtx): void {
  const attrs = attributesOf(node);
  const rel = stringAttrValue(findAttr(attrs, 'rel'));
  if (rel && rel.split(/\s+/).includes('canonical')) ctx.sawCanonical = true;
}

function checkMeta(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, ctx: WalkCtx): void {
  const attrs = attributesOf(node);
  const name = stringAttrValue(findAttr(attrs, 'name'));
  if (name !== 'robots') return;
  const content = stringAttrValue(findAttr(attrs, 'content'));
  if (!content) return;
  const tokens = content.toLowerCase().split(/\s*,\s*/);
  if (!tokens.includes('noindex')) return;
  ctx.tierB.push({
    checkId: 'RSC-08',
    path: ctx.path,
    url: urlFor(ctx.siteOrigin, ctx.path),
    summary: 'the code emits <meta name="robots" content="...noindex...">, worth a human look — never auto-removed, it may be deliberate',
  });
}

/**
 * CVL-151 CRO-01 — which autofill purpose, if any, the CODE declares.
 *
 * Read from `type`, `name` and `id` only. Never from placeholder or label
 * text: those are the words a visitor reads, they are frequently wrong about
 * what the field stores, and a wrong `autocomplete` token is worse than no
 * token — it fills the wrong value into a form somebody is about to send.
 * Returning null is the normal outcome and the rule is quiet about it.
 */
/**
 * Every pattern is ANCHORED over the whole normalised attribute value, and the
 * qualifier before each keyword is a closed list rather than `[a-z]*`.
 *
 * That is not tidiness. A substring match over the joined name/id read
 * `company_name` as `name` (so the browser would offer a person's name for a
 * company field), `hotel` as `tel` (`\b` after `tel` is satisfied by the end of
 * the word), and `smartphone` as a phone number. Each of those is the failure
 * this rule's own comment warns about — the wrong value filled into a form
 * somebody is about to send — reached from the detection side.
 *
 * Conservative on purpose: a field this table does not recognise produces no
 * finding at all, which costs an owner nothing.
 */
const AUTOFILL_BY_FIELD_KEY: ReadonlyArray<readonly [RegExp, CroAutofillToken]> = [
  [/^(?:|e|your|user|contact|work|home|primary|billing)(?:mail|email)(?:address)?$/, 'email'],
  [/^(?:|mobile|cell|home|work|day|contact|your|user|primary)(?:phone|telephone|mobile|tel)(?:number)?$/, 'tel'],
  [/^(?:first|given)name$/, 'given-name'],
  [/^(?:(?:last|family)name|surname)$/, 'family-name'],
  [/^(?:|full|your|contact|customer)name$/, 'name'],
];

/** Lowercase, separators dropped, so `first_name`, `firstName` and `first-name`
 * are one key rather than three patterns. */
const fieldKey = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '');

function autofillPurposeOf(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement): CroAutofillToken | null {
  const attrs = attributesOf(node);
  if (findAttr(attrs, 'autoComplete') || findAttr(attrs, 'autocomplete')) return null;
  // A spread can carry `type="password"`, or an `autoComplete` of its own — in
  // which case React's last-write-wins makes the spliced attribute inert and
  // the pull request changes nothing. Either way the scanner cannot see what
  // it is patching, which is the same refusal as an unreadable `type` below.
  if (attrs.properties.some((p) => ts.isJsxSpreadAttribute(p))) return null;

  const typeAttr = findAttr(attrs, 'type');
  const typeLiteral = stringAttrValue(typeAttr);
  // A `type` this scanner cannot read — `type={mode}` — is a type it cannot
  // rule out either, and `password` is inside that unknown. Absent is
  // different: HTML's own default is text, which is safe to assume.
  if (typeAttr && typeLiteral === null) return null;
  const type = (typeLiteral ?? 'text').toLowerCase();
  // A control that holds no autofillable value, whatever it is named. A hidden
  // field called `email` is the give-away case: the name says email and
  // annotating it would ask the browser to fill something nobody can see.
  // `search` is refused too — a box named `name` on a search form is a
  // search-by-name box, not a person.
  if (!['text', 'email', 'tel'].includes(type)) return null;

  // The NAME is the claim; the type only permits or refuses it.
  //
  // `name` first and alone when present: an `id` exists for `htmlFor`, so
  // reading past an explicit `name` the table rejected and taking the id
  // instead read `name="organisation" id="name"` as a person's name.
  const named = stringAttrValue(findAttr(attrs, 'name')) ?? stringAttrValue(findAttr(attrs, 'id'));
  const fromName = named === null ? null : (AUTOFILL_BY_FIELD_KEY.find(([re]) => re.test(fieldKey(named)))?.[1] ?? null);

  // `type="tel"` IS NOT A CLAIM ABOUT WHAT THE FIELD HOLDS. It is how you
  // force a numeric keypad, and it is the standard trick for card numbers,
  // CVCs, postcodes and one-time codes. Returning `tel` from it — which this
  // function used to do, without ever reading the name — proposed
  // `autoComplete="tel"` on a card field (the browser offers a phone number
  // where a card goes) and on an OTP field (destroying `one-time-code`
  // autofill). The guard could not catch it: `tel` is a legal token, so the
  // closed list checks the VOCABULARY and never whether the token fits the
  // field. So `tel` now requires the name to agree.
  if (type === 'tel') return fromName === 'tel' ? 'tel' : null;

  // `type="email"` is different in kind: the browser validates the value as an
  // address, so nobody reaches for it to get a keypad. It stands on its own —
  // but a name that says something ELSE is a contradiction, and a contradiction
  // is not a field this scanner understands well enough to patch.
  if (type === 'email') return fromName === null || fromName === 'email' ? 'email' : null;

  return fromName;
}

function checkInput(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, ctx: WalkCtx): void {
  if (!ctx.croEligible) return;
  const token = autofillPurposeOf(node);
  if (!token) return;
  ctx.tierA.push({
    checkId: 'CRO-01',
    ruleId: 'cro-autocomplete',
    path: ctx.path,
    url: urlFor(ctx.siteOrigin, ctx.path),
    patch: { path: ctx.path, content: spliceAfterTagName(ctx.source, node, ` autoComplete="${token}"`) },
    summary:
      `the code emits a ${token} field with no autoComplete, so a returning visitor's browser cannot ` +
      `fill it; patched with autoComplete="${token}" (from the field's own type/name, never from its label text)`,
  });
}

/**
 * CVL-151 CRO-02 — the submit button, annotated so `element_view` has a
 * denominator to divide by.
 *
 * `type="submit"` and nothing else. A `<button>` with no `type` is also a
 * submit by HTML default, but only inside a form, and this scanner does not
 * walk ancestors — claiming it would annotate every bare `<button>` in a repo,
 * including the ones that open menus, which is the "glob was the whole repo"
 * failure `diff-guard.ts` records, arriving from the scanner side instead.
 */
function checkButton(node: ts.JsxSelfClosingElement | ts.JsxOpeningElement, ctx: WalkCtx): void {
  if (!ctx.croEligible) return;
  const attrs = attributesOf(node);
  if (stringAttrValue(findAttr(attrs, 'type')) !== 'submit') return;
  if (findAttr(attrs, 'data-cvl-track')) return;
  ctx.tierA.push({
    checkId: 'CRO-02',
    ruleId: 'cro-track-cta',
    path: ctx.path,
    url: urlFor(ctx.siteOrigin, ctx.path),
    patch: { path: ctx.path, content: spliceAfterTagName(ctx.source, node, ' data-cvl-track=""') },
    summary:
      'the code emits a submit button the tracker cannot count impressions for, so per-CTA reach is ' +
      'unmeasurable on this page; patched with an empty data-cvl-track (no label is derived from the ' +
      "button's own words, which are page content)",
  });
}

function scanSource(file: RepoFile, framework: FrameworkInfo, siteOrigin: string): { tierA: TierAFinding[]; tierB: TierBFinding[] } {
  const kind = scriptKindFor(file.path);
  if (kind === null) return { tierA: [], tierB: [] };
  const sourceFile = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, kind);
  const ctx: WalkCtx = {
    path: file.path,
    source: file.content,
    siteOrigin,
    framework,
    tierA: [],
    tierB: [],
    sawCanonical: false,
    croEligible: /\.[jt]sx$/i.test(file.path),
    nextScript: nextScriptBindings(sourceFile),
  };

  const visit = (node: ts.Node): void => {
    // CVL-295 — `next/script` renders the tag itself, so it is the same check
    // on a different tag name. It is NOT a case of the switch below: that
    // switch is keyed on `intrinsicTagName`, which refuses a capitalised name
    // by design, and a component is matched by what it was imported from
    // rather than by what it is called.
    const bound = tagIdentifier(node);
    if (
      bound !== null &&
      ctx.nextScript.has(bound) &&
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node))
    ) {
      checkScriptCors(node, ctx);
    }
    const tag = intrinsicTagName(node);
    if (tag && (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node))) {
      switch (tag) {
        case 'img':
          checkImg(node, ctx);
          break;
        case 'html':
          checkHtml(node, ctx);
          break;
        case 'a':
          checkAnchor(node, ctx);
          break;
        case 'script':
          checkScript(node, ctx);
          checkScriptCors(node, ctx);
          break;
        case 'link':
          checkLink(node, ctx);
          break;
        case 'meta':
          checkMeta(node, ctx);
          break;
        case 'input':
          checkInput(node, ctx);
          break;
        case 'button':
          checkButton(node, ctx);
          break;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  // RSC-07 needs the whole file walked first — a canonical can appear
  // anywhere relative to where a route's other tags happen to sit.
  const looksLikeRoute = /\/(page|layout)\.[jt]sx$/i.test(file.path);
  if (looksLikeRoute && !ctx.sawCanonical) {
    ctx.tierB.push({
      checkId: 'RSC-07',
      path: file.path,
      url: urlFor(siteOrigin, file.path),
      summary:
        'this route declares no canonical link; adding one needs the production origin and the ' +
        'trailing-slash policy, so this is a suggestion only, never a patch',
    });
  }

  return { tierA: ctx.tierA, tierB: ctx.tierB };
}

/** Text-only: robots.txt has no tag to parse. Tier A only when BOTH the
 * directive is missing AND a sitemap already exists to point at — never
 * fabricates that a sitemap exists, and never creates a robots.txt that is
 * not there (the ticket's Tier-A item is "append to an EXISTING robots.txt"). */
function scanRobotsSitemap(files: readonly RepoFile[], siteOrigin: string): TierAFinding[] {
  const robots = files.find((f) => /(^|\/)robots\.txt$/i.test(f.path));
  if (!robots) return [];
  if (/^Sitemap:/im.test(robots.content)) return [];
  const hasSitemapFile = files.some((f) => /(^|\/)sitemap[\w-]*\.xml$/i.test(f.path));
  if (!hasSitemapFile) return [];

  const sitemapUrl = urlFor(siteOrigin, 'sitemap.xml');
  const withoutTrailingBlank = robots.content.replace(/\n+$/, '');
  const patched = `${withoutTrailingBlank}\nSitemap: ${sitemapUrl}\n`;
  return [
    {
      checkId: 'RSC-04',
      ruleId: 'robots-sitemap',
      path: robots.path,
      url: urlFor(siteOrigin, robots.path),
      patch: { path: robots.path, content: patched },
      summary: `robots.txt exists with no Sitemap: directive, and ${sitemapUrl} exists; patched to add it`,
    },
  ];
}

/**
 * CVL-278 / RSC-09 — the caller `cors-scan.ts` never had.
 *
 * That module finds cross-origin `<script>` tags with no `crossorigin`,
 * patches them and writes the PR body, and nothing in production reached any
 * of it: this scanner carried RSC-01..08 and CRO-01/02 and no CORS check, so
 * `Script error.` — the symptom the tracker deliberately drops at capture
 * because the browser describes it with nothing — had a fix that could not be
 * proposed. CVL-255 and CVL-260 both improved that module without noticing.
 *
 * THIS FUNCTION IS THE `.html` HALF. CVL-289 added the JSX half as an AST
 * check (`checkScriptCors`) plus a guard-rule change, which is what those two
 * needed to be — and this paragraph used to say `.html` ONLY and name the
 * guard's paths as `[/\.html?$/i]`. It is corrected rather than deleted
 * because a future reader makes a SECURITY judgement from it: `cors-fix` now
 * accepts JSX paths and carries a `valueAllowed` that accepts one value, and
 * anyone reasoning from the old sentence would get that wrong.
 *
 * The split is still real, and it is about how a tag is FOUND:
 *   - here, tag TEXT, because `findCorsGaps` matches the tag as written so
 *     `corsPatch` can substitute the literal string back — which is what makes
 *     an HTML patch reviewable as a one-attribute diff;
 *   - there, the AST, because over `.tsx` a text match also hits a
 *     commented-out or string-literal tag, and because React spells the
 *     attribute `crossOrigin`, which `corsPatch` does not produce.
 *
 * IT IS TEXT, NOT AST, and for HTML that is the point: `findCorsGaps` matches
 * the tag as written so `corsPatch` can substitute the literal string back,
 * which is what makes the patch reviewable as a one-attribute diff.
 *
 * THE HOST IS PRODUCER-CHOSEN TEXT. It comes from a `<script src>` in a file
 * this scanner was handed, and `repo-scan-loop.ts` puts these summaries into a
 * pull-request body a person reads before merging. `inert` inside a code span
 * is the shape CVL-240 set for RSC-03 and CVL-255 measured for the CORS body, after
 * measuring what GitHub's own renderer does to `_evil_.test` and `[::1]:3000`.
 * A critic found this one raw here.
 */
/**
 * The hosts, as one code span each. Producer-chosen text: it comes from a
 * `<script src>` in a file we were handed, and `repo-scan-loop.ts` puts these
 * summaries into a pull-request body a person reads before merging. `inert`
 * inside a code span is the shape CVL-240 set for RSC-03 and CVL-255 measured
 * against GitHub's own renderer.
 *
 * CVL-289 gave it a name because the JSX check emits the same sentence about
 * the same hosts, and two copies of a sanitiser is how one of them stops being
 * applied.
 */
function corsHosts(hosts: readonly string[]): string {
  // `%60` BEFORE `inert`, because `inert` DELETES a backtick and deleting
  // characters from a host produces another host: `` `evil.test` `` becomes
  // `evil.test`, a real domain the page chose. CVL-255 measured that;
  // CVL-288 is restoring it on the HTML path in parallel and this is the same
  // one line, in the one place both paths now go through.
  return hosts.map((h) => `\`${inert(h.replace(/`/g, '%60'))}\``).join(', ');
}

function corsSummary(hosts: readonly string[], subject: string): string {
  return (
    `the ${subject} loads cross-origin script(s) with no crossorigin attribute, so any error they ` +
    `throw arrives as an opaque "Script error." with no file, line or stack: ${corsHosts(hosts)}. ` +
    // CVL-288 landed this sentence on the HTML path while this branch was in
    // flight. It belongs to BOTH paths, not to the file extension: the
    // attribute asks for the detail, the response header is what permits it,
    // and a PR that cannot work alone reads as a complete fix without saying
    // so. Kept here, once, rather than re-pasted at the JSX call site.
    'Adding the attribute is half of it: those hosts must also send Access-Control-Allow-Origin. ' +
    'If a host is a CDN you configure, enable CORS on it — if it is a third party, this change is ' +
    'safe but will not help until they do.'
  );
}

const HTML_FILE = /\.html?$/i;

function scanCorsGaps(file: RepoFile, siteOrigin: string): TierAFinding[] {
  if (!HTML_FILE.test(file.path)) return [];
  const url = urlFor(siteOrigin, file.path);
  const findings = findCorsGaps(file.content, url);
  if (findings.length === 0) return [];

  // ONE finding per file, not per tag: the patch is the whole file either way,
  // and two findings would open two pull requests against the same file.
  return [
    {
      checkId: 'RSC-09',
      // The id `diff-guard.ts` registers and `106-cors-fix-pr` opens the PR
      // with. A rule id this repository does not know is denied by default,
      // which would leave the finding looking wired and refused at the door.
      ruleId: 'cors-fix',
      path: file.path,
      url,
      patch: { path: file.path, content: corsPatch(file.content, findings) },
      summary: corsSummary(findings.map((f) => f.host), 'file'),
    },
  ];
}

export function scanRepo(input: ScanInput): ScanResult {
  const tierA: TierAFinding[] = [];
  const tierB: TierBFinding[] = [];

  for (const file of input.files) {
    const found = scanSource(file, input.framework, input.siteOrigin);
    tierA.push(...found.tierA);
    tierB.push(...found.tierB);
    tierA.push(...scanCorsGaps(file, input.siteOrigin));
  }
  tierA.push(...scanRobotsSitemap(input.files, input.siteOrigin));

  return { tierA, tierB };
}
