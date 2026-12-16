/**
 * WHICH FILE RENDERS THIS PAGE, AND HOW TO CHANGE ITS TITLE (S18).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS
 * ────────────────────────────────────────────────────────────────────────────
 * Approving a content fix used to open a pull request adding
 * `content/<slug>.md` — a file the site does not read, in a format nothing
 * renders, with "nothing on the site changes until you merge" written under it.
 * That sentence was true and it was the problem: merging it changed nothing
 * either. The owner got a pull request for a file that does not exist in his
 * product.
 *
 * So an approval has to edit the REAL source of the page's title and
 * description. That means answering two questions this module answers and
 * nothing else in the repo did: which file renders `/pricing`, and where
 * inside it the title lives.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * IT REFUSES FAR MORE THAN IT ACCEPTS, ON PURPOSE
 * ────────────────────────────────────────────────────────────────────────────
 * Every branch that cannot be certain returns `null`, and `null` means "we do
 * not know where this lives, so we are not editing somebody's repository on a
 * guess". Specifically:
 *
 *   A DYNAMIC SEGMENT IS NOT A ROUTE WE CAN EDIT. `app/[slug]/page.tsx`
 *   renders a thousand pages, and rewriting its `metadata` export would change
 *   the title of every one of them to the title we wrote for one. Matched
 *   literally, never by pattern.
 *
 *   NO `metadata` EXPORT MEANS NO EDIT. Adding one is writing a new export
 *   into a file whose conventions we have not read — the page may set its
 *   title through a layout, a CMS, a `<Head>` component or `generateMetadata`,
 *   and a second source of truth for the title is worse than the wrong title.
 *
 *   A COMPUTED VALUE IS LEFT ALONE. `title: t('pricing.title')` is a call into
 *   a translation table; replacing it with a string would break every other
 *   language. Only a plain string literal is rewritten.
 *
 *   `generateMetadata` IS REFUSED BY NAME. It is a function whose output
 *   depends on its arguments, and the static analysis that could safely edit
 *   one is not analysis this module does.
 */

import ts from 'typescript';
import type { FrameworkInfo, RepoFile } from './reports/repo-framework';

/** What renders one page, and what kind of file it is. */
export interface RouteFile {
  path: string;
  /** `page` is the route's own file; `layout` is the template above it, which
   *  is what a theme-level fix edits. */
  kind: 'page' | 'layout';
}

const PAGE_EXTENSIONS = ['tsx', 'ts', 'jsx', 'js'] as const;

/** `https://site.test/a/b?x=1` -> `a/b`. Empty string for the home page. */
function segmentsOf(pageUrl: string): string | null {
  let pathname: string;
  try {
    pathname = new URL(pageUrl).pathname;
  } catch {
    // A pathname on its own is accepted too: some producers carry one, and
    // refusing it would be refusing a URL we can read.
    if (!pageUrl.startsWith('/')) return null;
    pathname = pageUrl;
  }
  const trimmed = pathname.replace(/^\/+|\/+$/g, '');
  // A dot in the last segment means a FILE was requested — `/robots.txt`,
  // `/brochure.pdf`. Those are not routes with a title.
  if (trimmed.split('/').pop()?.includes('.')) return null;
  // A segment that looks like a route parameter is not something we can match
  // literally, and matching it loosely is how one page's title lands on a
  // thousand.
  if (/\[|\]|:/.test(trimmed)) return null;
  return trimmed;
}

/** Every path a file could sit at, App Router and Pages Router, with and
 *  without a `src/` prefix. In the order they are preferred. */
function candidates(segments: string, kind: 'page' | 'layout'): string[] {
  const out: string[] = [];
  const roots = ['', 'src/'];
  for (const root of roots) {
    for (const ext of PAGE_EXTENSIONS) {
      if (kind === 'layout') {
        // The nearest layout, walking up: a fix to the template belongs to the
        // closest one that exists, not to the root.
        const parts = segments === '' ? [] : segments.split('/');
        for (let i = parts.length; i >= 0; i -= 1) {
          const dir = parts.slice(0, i).join('/');
          out.push(`${root}app/${dir ? `${dir}/` : ''}layout.${ext}`);
        }
        continue;
      }
      out.push(`${root}app/${segments ? `${segments}/` : ''}page.${ext}`);
      // Pages Router: `/about` is `pages/about.tsx` OR `pages/about/index.tsx`,
      // and the home page is `pages/index.tsx` in both spellings.
      out.push(`${root}pages/${segments || 'index'}.${ext}`);
      if (segments) out.push(`${root}pages/${segments}/index.${ext}`);
    }
  }
  return out;
}

/**
 * The file that renders `pageUrl`, or null.
 *
 * MATCHED AGAINST THE FILES THE SCAN ACTUALLY READ, not guessed from a
 * convention: a path that is not in `files` is a path we would be creating.
 */
export function routeFileFor(
  pageUrl: string,
  files: readonly RepoFile[],
  framework: FrameworkInfo,
  kind: 'page' | 'layout' = 'page',
): RouteFile | null {
  if (framework.name !== 'next') return null;
  const segments = segmentsOf(pageUrl);
  if (segments === null) return null;
  const byPath = new Map(files.map((f) => [f.path.replace(/\\/g, '/').replace(/^\.\//, ''), f]));
  for (const candidate of candidates(segments, kind)) {
    if (byPath.has(candidate)) return { path: candidate, kind };
  }
  return null;
}

export interface MetadataEdit {
  title?: string;
  description?: string;
}

/** Where a string literal sits in the source, so the edit is a splice rather
 *  than a re-print of somebody's file. */
interface Slot {
  start: number;
  end: number;
}

/** `export const metadata = { … }` — the object literal, or null. */
function metadataObject(source: ts.SourceFile): ts.ObjectLiteralExpression | null {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const exported = statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    for (const decl of statement.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== 'metadata') continue;
      if (decl.initializer && ts.isObjectLiteralExpression(decl.initializer)) return decl.initializer;
      // `export const metadata: Metadata = { … }` with a satisfies/as wrapper.
      if (decl.initializer && ts.isAsExpression(decl.initializer)
        && ts.isObjectLiteralExpression(decl.initializer.expression)) {
        return decl.initializer.expression;
      }
      if (decl.initializer && ts.isSatisfiesExpression(decl.initializer)
        && ts.isObjectLiteralExpression(decl.initializer.expression)) {
        return decl.initializer.expression;
      }
      return null;
    }
  }
  return null;
}

/** The span of a plain string-literal property value, or null when the
 *  property is missing or is anything other than a plain string. */
function stringSlot(object: ts.ObjectLiteralExpression, key: string): Slot | null {
  for (const prop of object.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
    if (name !== key) continue;
    // A COMPUTED VALUE IS LEFT ALONE: `title: t('pricing')` is a call into a
    // translation table, and replacing it with a string breaks every other
    // language on the site.
    if (!ts.isStringLiteral(prop.initializer) && !ts.isNoSubstitutionTemplateLiteral(prop.initializer)) {
      return null;
    }
    return { start: prop.initializer.getStart(object.getSourceFile()), end: prop.initializer.getEnd() };
  }
  return null;
}

/** A JavaScript single-quoted string. The value is ours — a drafted title —
 *  and it still gets escaped, because "ours" has meant "a model's" since S21. */
function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n]+/g, ' ')}'`;
}

export type MetadataPatchRefusal =
  | 'no-metadata-export'
  | 'generate-metadata'
  | 'value-is-not-a-string'
  | 'nothing-to-change';

/**
 * The file's source with its title and/or description replaced, or a refusal.
 *
 * SPLICED, NOT RE-PRINTED. `ts.createPrinter` would reformat the whole file and
 * the pull request would be a thousand-line diff nobody can review — which is
 * the same as no pull request, because it will not be merged.
 *
 * EDITS ARE APPLIED BACK TO FRONT so an earlier splice cannot move a later
 * offset. Getting this the other way round is a class of bug that produces
 * syntactically valid output with the wrong bytes in it, which no test that
 * only parses the result would catch.
 */
export function patchMetadata(
  source: string,
  filePath: string,
  edit: MetadataEdit,
): { content: string } | { refused: MetadataPatchRefusal } {
  const wanted = Object.entries(edit).filter(([, v]) => typeof v === 'string' && v.trim() !== '');
  if (wanted.length === 0) return { refused: 'nothing-to-change' };

  const file = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    /\.[jt]sx$/i.test(filePath) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  // `generateMetadata` is a function whose output depends on its arguments.
  // Refused BY NAME rather than ignored, so a page that uses it is reported as
  // something we chose not to touch instead of as a page with no title.
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === 'generateMetadata') {
      return { refused: 'generate-metadata' };
    }
  }

  const object = metadataObject(file);
  if (!object) return { refused: 'no-metadata-export' };

  const splices: Array<Slot & { text: string }> = [];
  for (const [key, value] of wanted) {
    const slot = stringSlot(object, key);
    if (!slot) return { refused: 'value-is-not-a-string' };
    splices.push({ ...slot, text: quote(String(value)) });
  }

  let out = source;
  for (const splice of splices.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, splice.start) + splice.text + out.slice(splice.end);
  }
  return { content: out };
}
