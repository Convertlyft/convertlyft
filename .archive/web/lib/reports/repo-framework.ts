/**
 * CVL-93 seam 1 — framework is a RECORD, not a string.
 *
 * "This repo uses Next.js" gates nothing a rule can act on. What a rule needs:
 * the version (which App Router behaviours it can rely on — a correct default
 * viewport, for one) and, per FILE, which router owns it — `app/` and `pages/`
 * legitimately coexist mid-migration, so "hasAppRouter" alone would misjudge
 * every `pages/` route in a repo that has both.
 */

export interface RepoFile {
  path: string;
  content: string;
}

export interface FrameworkInfo {
  name: 'next' | 'unknown';
  version: string | null;
  hasAppRouter: boolean;
  hasPagesRouter: boolean;
  /** Which router owns this path, or null when neither directory contains it. */
  routerFor(path: string): 'app' | 'pages' | null;
  /**
   * Whether the framework already injects a correct viewport meta tag for
   * this path, so a rule must never add a second one. True only for an App
   * Router route — Next.js's Pages Router and a plain repo supply nothing.
   */
  suppliesViewport(path: string): boolean;
}

function normalise(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** True when `dir` names a top-level segment of `path` — `app/x.tsx` and
 * `src/app/x.tsx` both qualify for `app`; `my-app/x.tsx` does not. */
function underDir(path: string, dir: string): boolean {
  const p = normalise(path);
  return p === dir || p.startsWith(`${dir}/`) || p.includes(`/${dir}/`);
}

export function detectFramework(files: readonly RepoFile[]): FrameworkInfo {
  const pkgFile = files.find((f) => normalise(f.path) === 'package.json');
  let version: string | null = null;
  if (pkgFile) {
    try {
      const pkg = JSON.parse(pkgFile.content) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      version = pkg.dependencies?.next ?? pkg.devDependencies?.next ?? null;
    } catch {
      version = null;
    }
  }
  const name: FrameworkInfo['name'] = version !== null ? 'next' : 'unknown';

  const hasAppRouter = name === 'next' && files.some((f) => underDir(f.path, 'app'));
  const hasPagesRouter = name === 'next' && files.some((f) => underDir(f.path, 'pages'));

  return {
    name,
    version,
    hasAppRouter,
    hasPagesRouter,
    routerFor(path: string) {
      if (name !== 'next') return null;
      if (underDir(path, 'app')) return 'app';
      if (underDir(path, 'pages')) return 'pages';
      return null;
    },
    suppliesViewport(path: string) {
      return name === 'next' && underDir(path, 'app');
    },
  };
}
