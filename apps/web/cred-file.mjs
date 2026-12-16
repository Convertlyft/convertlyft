/**
 * THE LOCAL CREDENTIALS FILE, read in one place (CVL-1037).
 *
 * The servers fall back to ~/.ai_credentials.env for a name missing from process.env (connect-server resolveEnv,
 * seo-guards resolveEnv, and the readCred of apps/web/server.mjs and apps/mcp-server/server.ts). Under a test runner
 * that fallback is how a test that deletes a name reached a real key: CVL-1036's ask tests made paid model calls on
 * any machine holding the file. So a test process never reads it: under VITEST, or in a child a test started
 * (CVL_NO_CRED_FILE=1, which hermetic-env.ts sets in the test process so every spread of process.env carries it, and
 * which a child given an env of its own must name, apps/web/tests/cred-file-guard.test.ts), this answers null as if
 * there were no file, unless CVL_TEST_LIVE=1. A child gets CVL_NO_CRED_FILE, not VITEST: 32 scripts run main() only
 * when VITEST is unset, so a child under VITEST would silently do nothing. Production sets neither.
 */
import fs from 'node:fs';
import { homedir } from 'node:os';

export const CRED_FILE = `${homedir()}/.ai_credentials.env`;

/** The file's text with any BOM stripped, or null: unreadable, or a test process. */
export function credFileText(path = CRED_FILE, env = process.env) {
  if ((env.VITEST || env.CVL_NO_CRED_FILE === '1') && env.CVL_TEST_LIVE !== '1') return null;
  try {
    return fs.readFileSync(path, 'utf8').replace(/^﻿/, '');
  } catch {
    return null;
  }
}
