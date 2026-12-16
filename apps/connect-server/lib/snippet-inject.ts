import { detectFramework, type RepoFile } from './reports/repo-framework.ts';

/**
 * CVL-15 seam 3 — where the tracker tag goes, and what to say when we are not
 * sure.
 *
 * THE RULE FROM THE TICKET, verbatim in behaviour: the PR always opens with
 * the snippet at the documented default and FLAGS it for manual placement
 * rather than failing or mis-injecting silently. Three things follow.
 *
 * 1. A framework we do not recognise is not a failure. If the repo has any
 *    shared HTML head we can see, the tag goes in it and the PR says plainly
 *    that we guessed.
 * 2. We never invent a file. If there is nothing that looks like a shared
 *    head or shell anywhere in the repo, we refuse and NAME what we looked
 *    for — opening a PR that creates `index.html` in someone's Next.js app
 *    would be worse than saying we could not find the place.
 * 3. We never move or delete a line. One line is added and that is the whole
 *    patch, which is also exactly what the `snippet-install` guard rule
 *    permits (`maxAdded: 1`, `maxRemoved: 0`).
 *
 * ONE LINE WORKS IN BOTH LANGUAGES, which is why this is not two injectors:
 * `<script src="…" data-workspace-key="…" defer></script>` is valid HTML and
 * valid JSX. `defer` is a bare attribute in both (JSX reads it as `true`), and
 * `data-*` attributes pass through React untouched.
 */

export type SnippetPlacement =
  /** Inside the shared `<head>`. Where the docs say it goes. */
  | 'head'
  /** In the shell, but not in a head — the tag still loads; it just loads
   *  later than it could, and the owner may want to move it. */
  | 'body'
  /** We recognised nothing and put it in the most head-like place we found. */
  | 'guessed';

export interface SnippetInjection {
  path: string;
  /** The whole file, patched. One line longer than what came in. */
  content: string;
  placement: SnippetPlacement;
  /**
   * Plain words for the pull request body. Says what we did and, when the
   * placement is not `head`, what to do about it — never "verify placement".
   */
  note: string;
}

export type SnippetPlan = SnippetInjection | { refused: string };

export function isRefused(plan: SnippetPlan): plan is { refused: string } {
  return 'refused' in plan;
}

/** Where the shared shell lives, in the order we prefer to edit it. */
const SHELL_CANDIDATES = ((): string[] => {
  const out: string[] = [];
  // `.js` and `.mjs` are here because `create-next-app` without TypeScript
  // emits `app/layout.js`, and round one refused that repo outright — a
  // DETECTED framework producing a failure, which is the one thing the
  // ticket's placement rule rules out. `root` is Remix's shell, which carries
  // a real <head> and costs nothing to look for.
  for (const name of ['app/layout', 'pages/_document', 'app/root']) {
    for (const dir of ['', 'src/']) {
      for (const ext of ['.tsx', '.jsx', '.ts', '.js', '.mjs']) out.push(`${dir}${name}${ext}`);
    }
  }
  return out;
})();

/**
 * Every path worth READING before planning an install — the shells above, plus
 * `package.json` (which is how the framework is detected at all) and the two
 * places a plain site keeps its front page. Exported because the push route
 * probes exactly this list rather than walking the customer's repository: the
 * injector can only ever write to a shell or an HTML page, so reading anything
 * else would be reading their code for no reason.
 */
export const SHELL_PROBE_PATHS: readonly string[] = [
  'package.json',
  ...SHELL_CANDIDATES,
  'index.html',
  'public/index.html',
  'src/app.html',
];

const normalise = (path: string): string => path.replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * The files a tag can live in and actually run. Mirrors the `snippet-install`
 * guard rule's `paths`, and is the same narrow surface for the same reason: a
 * rule reaching past its producer is the `next-image` failure waiting for a
 * second caller.
 */
const INSTALLABLE = /(\.html?$)|((^|\/)(layout|_document|root)\.(?:[jt]sx?|mjs)$)/i;

/** The closing tag to insert before, and what that placement is called. */
const ANCHORS: Array<{ closing: RegExp; placement: SnippetPlacement }> = [
  { closing: /<\/head>/i, placement: 'head' },
  // Next's Pages Router `_document` uses the `<Head>` COMPONENT, capital H —
  // a separate anchor rather than a case-insensitive `head`, because `</Head>`
  // and `</head>` are two different things and matching them with one
  // case-blind pattern is how a rule stops being able to say which it found.
  { closing: /<\/Head>/, placement: 'head' },
  { closing: /<\/body>/i, placement: 'body' },
  { closing: /<\/Body>/, placement: 'body' },
];

/**
 * Insert `line` on its own line immediately above the FIRST match — and only
 * when that match starts its own line.
 *
 * THE ANCHOR MUST BE AT THE START OF ITS LINE, and refusing otherwise is the
 * whole point. Round one inserted above the line CONTAINING the match, so a
 * compact layout —
 *
 *   return <html><head><title>x</title></head><body>{children}</body></html>;
 *
 * — put the tag above `return`, as a bare JSX expression statement. That
 * compiles, the guard allows it (one added line matching the pinned pattern),
 * the pull request says "we put the tag in your shared <head>", and the tag
 * never renders. A silent mis-injection wearing a confident label is precisely
 * what this ticket's placement rule forbids; skipping the anchor is not.
 */
function insertBefore(content: string, closing: RegExp, line: string): string | null {
  const match = closing.exec(content);
  if (!match) return null;
  const at = match.index;
  const lineStart = content.lastIndexOf('\n', at) + 1;
  const indent = content.slice(lineStart, at);
  if (!/^[ \t]*$/.test(indent)) return null;
  return `${content.slice(0, lineStart)}${indent}${line}\n${content.slice(lineStart)}`;
}

const NOTE = {
  head: 'We put the tag in your shared <head>, which is where it belongs — it will load on every page.',
  body:
    'We could not find a <head> in your shared layout, so the tag is at the end of the shell instead. ' +
    'It will still record every page. If you want it to start a fraction earlier, move this one line into a <head>.',
  guessed:
    'We did not recognise this project, so we put the tag in the most head-like place we could find. ' +
    'Please check it is on every page before you merge — and if it belongs somewhere else, move this one line.',
} as const;

/**
 * Decide the single-file, single-line patch that installs the tracker.
 *
 * `snippet` comes from `installSnippet()` and is never composed here: the
 * guard rule pins that exact string, and a second place that builds it is a
 * second place it can drift.
 */
export function planSnippetInstall(files: readonly RepoFile[], snippet: string): SnippetPlan {
  // Only where a tag would actually RUN. Round one matched the string
  // anywhere, so a README documenting the snippet or a test fixture blocked
  // the install with "the tracker tag is already in README.md".
  const already = files.find(
    (f) => INSTALLABLE.test(normalise(f.path)) && f.content.includes('data-workspace-key='),
  );
  if (already) {
    // Idempotence before the branch key even matters: a repo that already
    // carries a tag does not need a PR, and opening one that adds a second
    // tag would double every event on the site.
    return { refused: `the tracker tag is already in ${normalise(already.path)}` };
  }

  const framework = detectFramework(files);
  const byPath = new Map(files.map((f) => [normalise(f.path), f]));

  // 1. The framework's own shell, when we recognise the framework.
  if (framework.name === 'next') {
    for (const candidate of SHELL_CANDIDATES) {
      const file = byPath.get(candidate);
      if (!file) continue;
      for (const anchor of ANCHORS) {
        const patched = insertBefore(file.content, anchor.closing, snippet);
        if (patched === null) continue;
        return {
          path: candidate,
          content: patched,
          placement: anchor.placement,
          note: NOTE[anchor.placement],
        };
      }
    }
  }

  // 2. Any HTML page with a head. A plain site, or a Next repo whose layout we
  //    could not read — either way this is a real shared head often enough to
  //    be worth proposing, and the note says we guessed when it is a guess.
  const html = files
    .map((f) => ({ ...f, path: normalise(f.path) }))
    .filter((f) => /\.html?$/i.test(f.path))
    // Shortest path first: `index.html` beats `docs/legacy/old.html`.
    .sort((a, b) => a.path.length - b.path.length);
  for (const file of html) {
    for (const anchor of ANCHORS) {
      const patched = insertBefore(file.content, anchor.closing, snippet);
      if (patched === null) continue;
      // ALWAYS `guessed` on this branch, whatever the anchor was. This is the
      // generic fallback: we found an HTML file with a head, and we do not
      // know that it is the SHARED head — a repo can carry a dozen .html
      // files and one of them being a template is a guess, not a detection.
      // The ticket's rule is that an undetected framework produces a flagged
      // pull request, and reading a real <head> is not the same as knowing
      // whose page it is.
      return { path: file.path, content: patched, placement: 'guessed', note: NOTE.guessed };
    }
  }

  // 3. Nothing. Named, so the owner can tell us where to look rather than
  //    reading "could not install" and guessing what we needed.
  return {
    refused:
      'we could not find a safe place to add the tag — we looked for app/layout, ' +
      'pages/_document, app/root and any .html file, needing a closing </head> or ' +
      '</body> that starts its own line. A shell written on one line is the common ' +
      'reason: we will not insert into the middle of a line we cannot read',
  };
}
