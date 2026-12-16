// <lastmod> for the sitemap the staging build ships (SEO-LINKS-COMPETITORS.md
// checklist 17). Each URL gets the date its page file was last committed.
//
// The source `Home Page/site/sitemap.xml` stays a plain list of <loc>s on
// purpose: a date written into the source by hand is stale the moment the next
// page edit lands, and a date written by a dev-time script changes the
// sitemap's own commit, which would need the script again — a loop. The build
// owns it instead, from history it already has: deploy-prod checks out with
// fetch-depth 0. A SHALLOW clone (deploy-staging) would read every file as
// HEAD's date, which is a lie, so there the sitemap ships without lastmod.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

/**
 * Pages a function renders (staging/vercel.json rewrites), not a file in Home Page/site: the repo
 * files that render them. /pricing used to show 2026-09-29, the date the deleted pricing.html last
 * changed, while /api/pricing served a newer page (CVL-419 own-site audit, 2026-10-22).
 */
export const RENDERED_BY = {
  'pricing.html': ['staging/api/pricing.mjs', 'staging/api/_lib/pricing-page.mjs', 'staging/api/_lib/pricing-page-v2.mjs', 'packages/db/src/pricing-v2.ts'],
};

/** YYYY-MM-DD of the newest of a page's own files (RENDERED_BY, else Home Page/site/<file>), or null. */
export function pageLastmod(file, site, repo) {
  const files = RENDERED_BY[file]?.map((f) => path.join(repo, f)) ?? [path.join(site, file)];
  return files.map((f) => gitLastmod(f, repo)).filter(Boolean).sort().at(-1) ?? null;
}

/** The page file behind a sitemap URL: / is index.html, /x is x.html. */
export function fileForLoc(loc) {
  const p = new URL(loc).pathname;
  return p === '/' ? 'index.html' : `${p.replace(/^\//, '')}.html`;
}

/**
 * The sitemap with `<lastmod>` after each `<loc>`, from `dateFor(pageFile)`
 * (YYYY-MM-DD, or null to leave that URL undated). Any lastmod already there is
 * replaced, so a second run gives the same answer as the first.
 */
export function addLastmod(xml, dateFor) {
  return xml.replace(/<loc>([^<]+)<\/loc>(?:<lastmod>[^<]*<\/lastmod>)?/g, (_m, loc) => {
    const d = dateFor(fileForLoc(loc));
    return d ? `<loc>${loc}</loc><lastmod>${d}</lastmod>` : `<loc>${loc}</loc>`;
  });
}

const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });

/** YYYY-MM-DD (UTC) of the last commit that touched `file`, or null (no git, shallow clone, never committed). */
export function gitLastmod(file, repo) {
  const shallow = git(['rev-parse', '--is-shallow-repository'], repo);
  if (shallow.status !== 0 || shallow.stdout.trim() !== 'false') return null;
  const log = git(['log', '-1', '--format=%cI', '--', path.relative(repo, file)], repo);
  const iso = log.status === 0 ? log.stdout.trim() : '';
  if (!iso) return null;
  return new Date(iso).toISOString().slice(0, 10);
}
