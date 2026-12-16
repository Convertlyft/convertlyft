// THE MARKETING SITE'S FREE-TOOL RESULTS, BUILT FROM THE ROOM'S OWN MODULES (S39).
//
// The marketing site (`Home Page/site`) is static files with no bundler, and
// the free /agent-readiness tool must say what the room's Pages › AI agents
// area says about the same crawler answer: the same copy gate, the same
// site-text guard, the same words (apps/web/src/free-tools/
// agent-readiness-result.js says which modules). A hand-copied browser
// version of those modules would be the drift this repo has already paid for
// once — the share page kept its own copy of the evidence words and the two
// disagreed for a month. So the result script is BUILT, at deploy, from the
// modules themselves, and never committed: like llms.txt, there is no source
// file in `Home Page/site` for anybody to edit by mistake.
//
// One IIFE per tool, for the browser, no module loader needed: the page loads
// it with a plain <script src> and it does its one job as it loads. The
// origin-trial script is built the same way, from the dashboard's own
// injector, so the two tool pages share it rather than copy it.
//
// Called by scripts/build-staging.mjs (step c3) and by the tests, which build
// it into a temporary directory and run the real artifact.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// From the file path, not `new URL('.', import.meta.url)`: under a DOM test
// environment the global URL is the DOM's, which node's fileURLToPath refuses.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FREE_TOOLS = path.join(repo, 'apps', 'web', 'src', 'free-tools');

/** Published path -> source module. The pages name the published paths. */
export const PUBLIC_TOOLS = Object.freeze({
  // /agent-readiness's result, from the room's own modules.
  'agent-readiness-result.js': path.join(FREE_TOOLS, 'agent-readiness-result.js'),
  // Both tool pages' origin-trial script, from the dashboard's own injector.
  'webmcp-trial.js': path.join(FREE_TOOLS, 'webmcp-trial.js'),
  // CVL-602 R2: a finished /seo-audit?scan= result's hydration: the server-rendered report, adopted.
  'seo-audit-report.js': path.join(FREE_TOOLS, 'free-scan-report-hydrate.jsx'),
});

/**
 * Bundle every public tool into `outdir`. Throws on the first build error, so
 * a broken import fails the deploy, not the first visitor.
 *
 * `trialToken` is Chrome's WebMCP origin-trial token for convertlyft.example (a
 * deploy variable, WEBMCP_TRIAL_TOKEN, passed only by a production build). It
 * is built into webmcp-trial.js as a string literal, so it is checked first:
 * a token is base64 and nothing else, and anything else is refused rather than
 * written into a script. Empty builds a script that injects nothing.
 * @param {{ outdir: string, trialToken?: string }} opts
 * @returns {Promise<string[]>} the files written
 */
export async function buildPublicTools({ outdir, trialToken = '' }) {
  if (trialToken !== '' && !/^[A-Za-z0-9+/]+={0,2}$/.test(trialToken)) {
    throw new Error('WEBMCP_TRIAL_TOKEN is not a base64 origin-trial token');
  }
  const esbuild = await import('esbuild');
  const written = [];
  for (const [published, source] of Object.entries(PUBLIC_TOOLS)) {
    const outfile = path.join(outdir, published);
    await esbuild.build({ ...toolOptions(source, trialToken), outfile });
    written.push(outfile);
  }
  return written;
}

/** One tool's bundle, as the deploy builds it (and as publicToolInputs reads it). */
function toolOptions(source, trialToken) {
  return {
    entryPoints: [source],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    // The marketing site supports what seo-audit.js supports; this keeps the
    // bundle's syntax at that floor rather than at whatever the source uses.
    target: ['es2019'],
    minify: true,
    legalComments: 'none',
    logLevel: 'warning',
    // React's production build, and JSX without React in scope (the report's room components, CVL-602).
    jsx: 'automatic',
    define: { __CVL_WEBMCP_TRIAL_TOKEN__: JSON.stringify(trialToken), 'process.env.NODE_ENV': '"production"' },
  };
}

/**
 * CVL-520 review: every file the public tools are bundled from, repo-relative, from esbuild's own metafile, so an
 * import added to any of them is in this list the moment it is written. Nothing is written to disk.
 * @returns {Promise<string[]>}
 */
export async function publicToolInputs() {
  const esbuild = await import('esbuild');
  const inputs = new Set();
  for (const source of Object.values(PUBLIC_TOOLS)) {
    const built = await esbuild.build({ ...toolOptions(source, ''), write: false, metafile: true, absWorkingDir: repo });
    for (const file of Object.keys(built.metafile.inputs)) inputs.add(file);
  }
  return [...inputs].sort();
}

