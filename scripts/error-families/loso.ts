// CVL-515 S3a (Orch 2026-11-01; the owner's order of 10-27 stands: S2 → S3, S1 waits for its exit gate): DOES A SITE'S
// CRAWL PREDICT WHICH THIRD-PARTY SCRIPT WILL THROW THERE? Leave-one-site-out: each site's predictions are learned from
// the OTHER sites only, then scored against that site's own error groups. Offline: it reads a dataset file and prints a
// report; it writes nothing (never error_owner_signatures, which CVL-403 fills).
//
// Run from the repo root:
//   node_modules/.bin/vite-node scripts/error-families/loso.ts -- <errors.json> <scripts.json> [--min-sites 2] [--min-lower 0.2]
// errors.json is errors.sql's output (the app database), scripts.json is scripts.sql's (the crawler's); see their headers.
// A family is a script's host and its file's stem; an error's family is the third-party script its culprit names, or the
// script a resource error failed to load. Noise is what the one classifier set aside (error-owner.ts: ours, browser,
// network); CVL-513 and CVL-516 move more there as they land.
import { readFileSync } from 'node:fs';
import { isSetAside, type ErrorOwner } from '../../packages/db/src/error-owner';

export interface ErrorGroup { fingerprint: string; kind: string; owner: string; title: string; culprit: string | null; events: number }
export interface SiteData { site: string; scripts: string[]; errors: ErrorGroup[] }
export interface Options { minSites: number; minLower: number }
export const DEFAULTS: Options = { minSites: 2, minLower: 0.2 };

const SCRIPT_FILE = /\.(?:m?js)$/i;

/** cdn.shopify.com/extensions/0a1b…/standard-actions-1.2.3.min.js → "cdn.shopify.com standard-actions". Null: not a
 *  web URL, or a file with no name left once its versions and hashes are out. */
export function scriptFamily(url: string): string | null {
  let u: URL;
  try { u = new URL(url.startsWith('//') ? `https:${url}` : url); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const file = u.pathname.split('/').filter(Boolean).pop() ?? '';
  const stem = file.replace(/(\.min)?\.m?js$/i, '').split(/[-._]/).filter((t) => t && !/\d/.test(t)).join('-').toLowerCase();
  return host && stem ? `${host} ${stem}` : null;
}

/** The family of an error group: the script on ANOTHER host its culprit names ("fn (host/path:line)", error-fingerprint.ts
 *  elsewhereCulprit), or the script a resource error failed to load (its title is the bare URL). Null: a frame on the
 *  site's own host (the culprit names a path only), an inline throw, a request. */
export function errorFamily(g: ErrorGroup): string | null {
  if (g.kind === 'resource') return SCRIPT_FILE.test(safePath(g.title)) ? scriptFamily(g.title) : null;
  if (g.kind !== 'exception' || !g.culprit) return null;
  const where = /\(([^()]*)\)\s*$/.exec(g.culprit)?.[1]?.replace(/(?::\d+){1,2}$/, '') ?? '';
  if (!where || where.startsWith('/') || !SCRIPT_FILE.test(safePath(`https://${where}`))) return null;
  return scriptFamily(`https://${where}`);
}
function safePath(url: string): string {
  try { return new URL(url).pathname; } catch { return ''; }
}

export const isNoise = (g: ErrorGroup): boolean => isSetAside(g.owner as ErrorOwner);

/** Wilson score interval's lower bound: "seen on k of n sites", said no more strongly than n allows. */
export function wilsonLower(k: number, n: number, z = 1.96): number {
  if (n === 0) return 0;
  const p = k / n;
  const d = 1 + (z * z) / n;
  return Math.max(0, (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d);
}

interface Prepared { site: string; exposure: Set<string>; truth: Set<string>; noise: number; unkeyed: number; keyed: number }
function prepare(s: SiteData): Prepared {
  const exposure = new Set(s.scripts.map(scriptFamily).filter((f): f is string => f !== null));
  const truth = new Set<string>();
  let noise = 0;
  let unkeyed = 0;
  for (const g of s.errors) {
    if (isNoise(g)) { noise += 1; continue; }
    const f = errorFamily(g);
    if (f) truth.add(f); else unkeyed += 1;
  }
  return { site: s.site, exposure, truth, noise, unkeyed, keyed: s.errors.length - noise - unkeyed };
}

export interface SiteResult { site: string; predicted: string[]; hits: string[]; truth: number; truthInCrawl: number; noise: number; unkeyed: number; naive: { predicted: number; hits: number } }
export interface FamilyRow { family: string; exposed: number; errored: number; lower: number }
export interface Result { options: Options; sites: SiteResult[]; families: FamilyRow[]; totals: Totals }
export interface Totals { predicted: number; hits: number; truth: number; truthInCrawl: number; naivePredicted: number; naiveHits: number; noise: number; unkeyed: number }

/** Families seen on at least `minSites` of `pool`'s sites that load them, with how many of those sites it threw on. */
function library(pool: Prepared[]): Map<string, { exposed: number; errored: number }> {
  const lib = new Map<string, { exposed: number; errored: number }>();
  for (const p of pool) for (const f of p.exposure) {
    const row = lib.get(f) ?? { exposed: 0, errored: 0 };
    row.exposed += 1;
    if (p.truth.has(f)) row.errored += 1;
    lib.set(f, row);
  }
  return lib;
}

/** Leave one site out, for every site. A site's own errors never reach its own predictions (the leak test pins it). */
export function loso(data: SiteData[], options: Options = DEFAULTS): Result {
  const all = data.map(prepare);
  const sites = all.map((held) => {
    const lib = library(all.filter((p) => p !== held));
    const predicted = [...held.exposure].filter((f) => {
      const row = lib.get(f);
      return row !== undefined && row.exposed >= options.minSites && wilsonLower(row.errored, row.exposed) >= options.minLower;
    }).sort();
    // The no-library baseline: every script the crawl saw that another site loads too is predicted to throw.
    const naive = [...held.exposure].filter((f) => (lib.get(f)?.exposed ?? 0) >= 1);
    return {
      site: held.site, predicted, hits: predicted.filter((f) => held.truth.has(f)),
      truth: held.truth.size, truthInCrawl: [...held.truth].filter((f) => held.exposure.has(f)).length, noise: held.noise, unkeyed: held.unkeyed,
      naive: { predicted: naive.length, hits: naive.filter((f) => held.truth.has(f)).length },
    };
  });
  const whole = library(all);
  const families = [...whole].filter(([, r]) => r.exposed >= options.minSites)
    .map(([family, r]) => ({ family, exposed: r.exposed, errored: r.errored, lower: wilsonLower(r.errored, r.exposed) }))
    .sort((a, b) => b.lower - a.lower || b.exposed - a.exposed || a.family.localeCompare(b.family));
  const sum = (f: (s: SiteResult) => number) => sites.reduce((n, s) => n + f(s), 0);
  const totals = {
    predicted: sum((s) => s.predicted.length), hits: sum((s) => s.hits.length), truth: sum((s) => s.truth), truthInCrawl: sum((s) => s.truthInCrawl),
    naivePredicted: sum((s) => s.naive.predicted), naiveHits: sum((s) => s.naive.hits), noise: sum((s) => s.noise), unkeyed: sum((s) => s.unkeyed),
  };
  return { options, sites, families, totals };
}

const pct = (k: number, n: number) => (n ? `${((100 * k) / n).toFixed(1)}% (${k}/${n})` : '–');

/** The report the card gets: method, totals against the no-library baseline, per site, and the family table. */
export function report(r: Result, label: string): string {
  const t = r.totals;
  return [
    `## CVL-515 S3a — leave-one-site-out, script-keyed error families (${label})`,
    '',
    `Sites: ${r.sites.length}. A family is predicted for a site when the OTHER sites that load it number at least ${r.options.minSites} and the Wilson lower bound of "threw on k of n" is at least ${r.options.minLower}. Noise set aside by the classifier: ${t.noise} groups; groups with no script family (a site frame, an inline throw, a request): ${t.unkeyed}.`,
    '',
    '| | library (LOSO) | no library (every script the crawl saw that another site loads too) |',
    '|---|---|---|',
    `| predictions | ${t.predicted} | ${t.naivePredicted} |`,
    `| precision | ${pct(t.hits, t.predicted)} | ${pct(t.naiveHits, t.naivePredicted)} |`,
    `| recall, of the families the crawl could see | ${pct(t.hits, t.truthInCrawl)} | ${pct(t.naiveHits, t.truthInCrawl)} |`,
    `| recall, of every keyed family that threw | ${pct(t.hits, t.truth)} | ${pct(t.naiveHits, t.truth)} |`,
    '',
    `The crawl saw the script of ${pct(t.truthInCrawl, t.truth)} of the families that threw (the rest are injected after load, e.g. by a tag manager).`,
    '',
    '| site | predicted | hits | threw (keyed) | of those in the crawl |',
    '|---|---|---|---|---|',
    ...r.sites.map((s) => `| ${s.site} | ${s.predicted.length} | ${s.hits.length} | ${s.truth} | ${s.truthInCrawl} |`),
    '',
    `| family (on ≥ ${r.options.minSites} sites) | threw on k of n sites that load it | Wilson lower |`,
    '|---|---|---|',
    ...r.families.map((f) => `| ${f.family} | ${f.errored} of ${f.exposed} | ${f.lower.toFixed(2)} |`),
  ].join('\n');
}

/** errors.sql's rows and scripts.sql's rows, joined by the crawl's run id. A site with no crawl has no exposure. */
export function joinDataset(errors: { site: string; run_id: string | null; errors: ErrorGroup[] }[], scripts: { run_id: string; scripts: string[] }[]): SiteData[] {
  const byRun = new Map(scripts.map((s) => [s.run_id, s.scripts]));
  return errors.map((e) => ({ site: e.site, errors: e.errors ?? [], scripts: (e.run_id && byRun.get(e.run_id)) || [] }));
}

// Run as a script (vite-node passes only the arguments after its own path), never when the tests import it.
if (!process.env.VITEST) {
  const args = process.argv.slice(2).filter((a) => a !== '--' && !a.endsWith('loso.ts'));
  const flag = (name: string, fallback: number) => {
    const i = args.indexOf(name);
    return i >= 0 ? Number(args.splice(i, 2)[1]) : fallback;
  };
  const options = { minSites: flag('--min-sites', DEFAULTS.minSites), minLower: flag('--min-lower', DEFAULTS.minLower) };
  const [errorsFile, scriptsFile] = args;
  if (!errorsFile || !scriptsFile) throw new Error('usage: loso.ts -- <errors.json> <scripts.json> [--min-sites n] [--min-lower x]');
  const data = joinDataset(JSON.parse(readFileSync(errorsFile, 'utf8')), JSON.parse(readFileSync(scriptsFile, 'utf8')));
  console.log(report(loso(data, options), `${errorsFile} + ${scriptsFile}`));
}
