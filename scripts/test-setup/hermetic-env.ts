/**
 * HERMETIC TEST ENV — the root vitest `setupFiles` entry.
 *
 * CI holds no live keys, so CI was always hermetic. A local run inherited the
 * developer's shell: one started real crawls on the production crawler and
 * could have spent model credits. Before any test file loads, this deletes
 * every variable that would let code reach a live service, so a local run
 * sees what CI sees. A test that needs a value stubs it itself (CI proves
 * every test already does).
 *
 * Opt out for a deliberately live run with CVL_TEST_LIVE=1.
 */

/** Whole families: crawler, model providers, SEO data, email, payments,
 *  connectors, chat, CRM, hosting, the database itself. */
const PREFIXES = [
  'SEO_SPIDER_', 'SPIDER_', 'CRAWLER_',
  'OPENROUTER_', 'ANTHROPIC_', 'OPENAI_',
  'DATAFORSEO_', 'CONVERTLYFT_DATAFORSEO_',
  'RESEND_', 'SUPABASE_', 'STRIPE_', 'CVL_STRIPE_', 'PIPEDREAM_',
  'SLACK_', 'CVL_TELEGRAM_', 'MAUTIC_', 'KANEO_', 'RAILWAY_', 'GOOGLE_ADS_',
  'CONVERTLYFT_GITHUB_', 'CONVERTLYFT_GH_APP_', 'CVL_DOMAINS_',
];

/** Any credential-shaped name, so a key added later is covered too. */
const SUFFIXES = ['_API_KEY', '_SECRET', '_SECRET_KEY', '_TOKEN', '_PASSWORD', '_SERVICE_ROLE_KEY', '_PRIVATE_KEY_BASE64'];

const NAMES = new Set([
  'DATABASE_URL', 'DATABASE_DIRECT_URL', 'DASHBOARD_DATABASE_URL',
  'GITHUB_TOKEN', 'GH_TOKEN', 'SENTRY_DSN', 'VITE_SENTRY_DSN', 'DATAFORSEO_BASE64',
]);

export function isLiveServiceVar(name: string): boolean {
  return NAMES.has(name) || PREFIXES.some((p) => name.startsWith(p)) || SUFFIXES.some((s) => name.endsWith(s));
}

/**
 * THE CREDENTIALS FILE IS THE SECOND LAYER'S JOB (CVL-1037). The servers fall back to ~/.ai_credentials.env for a
 * name missing from process.env, and they read it only through apps/web/cred-file.mjs, which refuses it under VITEST
 * (CVL_TEST_LIVE=1 opts out). So a deleted name stays unset here exactly as on CI. This file used to blank every name
 * the file holds to '' instead; that was undone by any test that deleted a name (CVL-1036), it never stopped the two
 * readCred functions ('' fell through to the file), and it turned `process.env.X ??= 'fake'` into the real value.
 */
export function scrubLiveEnv(env: NodeJS.ProcessEnv = process.env): void {
  if (env.CVL_TEST_LIVE === '1') return;
  for (const name of Object.keys(env)) if (isLiveServiceVar(name)) delete env[name];
  // CVL-1037: carried by every child that spreads process.env; a child given an env of its own names it itself.
  env.CVL_NO_CRED_FILE = '1';
}

scrubLiveEnv();
// CVL-388: unset, CVL_ROLLUP_READS now means every rollup read (rollup-read.mjs DEFAULT_ROLLUP_READS). Tests read
// today's SQL unless they name one, as they did before the default.
process.env.CVL_ROLLUP_READS ??= '';
