// The start command every Railway service runs (railway-fleet.mjs applies it). Its own module because
// railway-fleet.mjs authenticates at import and so cannot be imported by a test.
//
// Every service starts through scripts/run-job.ts: it runs the job's own command and, when that exits
// non-zero or is killed without having written its job_runs marker, writes a failed one (2026-10-17).

/**
 * vite-node strips EVERY `--` token from a script's argv, not only the first (2026-10-19: operator-worker's
 * `npm run --silent operator -- --schedule --once` reached npm as `… operator --schedule --once`, npm took the
 * flags as its own config, and the worker crashed for want of --once). So a `--` inside the job's own command
 * is written as this token, which vite-node passes through, and run-job.ts turns it back into `--`.
 */
export const JOB_DASHDASH = '@--';

/**
 * CVL-825 (Ask Lead, INFO1 on #2314): how long Railway keeps a replaced job container after SIGTERM. With none it was
 * removed ~155 ms after "Stopping Container", too soon for run-job to stop the job and write its failed marker.
 */
export const JOB_DRAINING_SECONDS = 30;

/** @param {{ name: string, start: string }} job */
export function startCommandOf(job) {
  const own = job.start.replace(/(^|\s)--(?=\s|$)/g, `$1${JOB_DASHDASH}`);
  // CVL-633: vite-node itself (a dependency, so its bin is in every image), not through npx: npx runs it inside a
  // `sh -c`, and on a redeploy's SIGTERM that sh died without passing the signal on, so run-job never heard it and
  // never wrote the killed run's failed marker.
  return `node_modules/.bin/vite-node scripts/run-job.ts ${job.name} -- ${own}`;
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * is held back unless --cutover is passed or --only NAMES it. CVL-633: named in --only without --cutover it was
 * skipped without a word, so digest-cron, heatmap-capture and replay-sweep never got run-job in front of them on
 * Railway (found 12 Nov 2026: plain `npm run`, no start row, no failed row for a killed run).
 * @template {{ name: string, legacy: boolean }} J
 * @param {readonly J[]} fleet
 * @param {{ cutover: boolean, only?: readonly string[] }} opts
 * @returns {J[]}
 */
export function wantedJobs(fleet, { cutover, only }) {
  return fleet.filter((job) => (only ? only.includes(job.name) : cutover || !job.legacy));
}

/**
 * The job's own argv from what run-job.ts receives after its service name: the separator `--` (when
 * vite-node left it) dropped, and every JOB_DASHDASH back to `--`.
 * @param {readonly string[]} after
 */
export function jobArgvOf(after) {
  const rest = after[0] === '--' ? after.slice(1) : after;
  return rest.map((t) => (t === JOB_DASHDASH ? '--' : t));
}

/**
 * CVL-862: where railway-fleet reads a variable on the machine that runs it, for every service it configures (a
 * worker's own varSources first). Every Railway service spends on the PROD OpenRouter key, the one metering-reconcile
 * [removed when published: a note that named a real site or a private business detail]
 * and site-reviews was found holding it on 10 Nov.
 */
export const FLEET_VAR_SOURCES = Object.freeze({ OPENROUTER_API_KEY: 'OPENROUTER_API_KEY_PROD' });

/**
 * What --apply upserts for one service: each variable from its source name. One not set here is left out and listed
 * as missing ("SOURCE (→ NAME)" when the names differ).
 * @param {{ vars: readonly string[], varSources?: Readonly<Record<string, string>> }} service
 * @param {Record<string, string | undefined>} env
 */
export function serviceVariables(service, env) {
  /** @type {Record<string, string>} */
  const variables = {};
  const missing = [];
  for (const name of service.vars) {
    const from = service.varSources?.[name] ?? FLEET_VAR_SOURCES[name] ?? name;
    if (env[from]) variables[name] = env[from];
    else missing.push(from === name ? name : `${from} (→ ${name})`);
  }
  return { variables, missing };
}

/**
 * The services --apply refuses, changing nothing: they hold a variable FLEET_VAR_SOURCES maps and its source is not
 * [removed when published: a note that named a real site or a private business detail]
 * @param {readonly { name: string, vars: readonly string[], varSources?: Readonly<Record<string, string>> }[]} services
 * @param {Record<string, string | undefined>} env
 */
export function unsourcedServices(services, env) {
  return services.filter((s) => s.vars.some((name) => name in FLEET_VAR_SOURCES && !env[s.varSources?.[name] ?? FLEET_VAR_SOURCES[name]])).map((s) => s.name);
}
