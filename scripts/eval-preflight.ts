/**
 * CVL-329 — the preflight `scripts/mcp-eval.ts` claimed to run.
 *
 * That script gated its paid run on `!apiKey` while its own error message said
 * the key "is not set or is not valid". `!apiKey` is false for any non-empty
 * string, so a revoked, rotated or typo'd key sailed through: the run built the
 * fixture database and all three fixtures, connected the client, catalogued
 * eleven tools, and then died on the first model call with a nine-frame stack
 * trace — instead of the three-line message written for exactly that case,
 * which names `--dry-run` as the way to check everything except the model.
 *
 * A check that reports success without asking its question. Same shape as the
 * false-pass defects this fleet keeps finding in its own tooling, in the tool
 * that decides whether the MCP tool descriptions are any good.
 *
 * IT IS A MODULE RATHER THAN A BLOCK IN THE SCRIPT because the script runs its
 * work at module top level: importing it to test the preflight would run the
 * eval. This is the smallest thing that can be asserted without spawning a
 * process.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: fall back to another provider, downgrade a
 * failure into a score, or run when `--dry-run` is set. The script's refusal to
 * score a run that could not reach the model is the reason CVL-193 did not
 * close on five fabricated failures, and this check exists to make that refusal
 * arrive earlier and in words, never to replace it.
 */

/**
 * Free and authenticated: the cheapest question that distinguishes a live key
 * from a well-formed dead one.
 *
 * IT LIVES IN `scripts/` AND NOT IN `apps/web/lib`, and round 1 of this ticket
 * got that wrong. Putting it under `lib/` reddened `94-contract-canary` — no
 * vendor host may hide in a module — so I declared the host in
 * `VENDOR_ENDPOINTS`, which then reddened `316-vendor-probe-coverage`: every
 * declared vendor needs a nightly probe or a skip that turns CI red until
 * someone adds one.
 *
 * Both gates were right and the second one is the useful signal. `VENDOR_ENDPOINTS`
 * is the PRODUCT's vendor contract surface and the nightly canary probes what
 * production depends on. **The product never calls this host.** Only a dev
 * script does, and asking the nightly sweep to hold a paid model API's contract
 * on the product's behalf would be a claim about a dependency that does not
 * exist.
 */
/**
 * CVL-193. The host, in ONE place, overridable by `ANTHROPIC_BASE_URL`.
 *
 * The default is unchanged, so nobody holding a real Anthropic key sees any
 * difference. The override exists because the eval was carried for a day as
 * "blocked on one working ANTHROPIC_API_KEY" while a live credential that
 * speaks the identical Messages protocol — tool_use blocks, stop_reason,
 * anthropic-version — already sat on this machine. Two hardcoded hosts were
 * the whole blocker; a credential nobody needed to buy was not.
 *
 * It is a base, not a full URL, because the probe and the messages call are two
 * different paths on the same host and a second copy of the default is how they
 * drift apart.
 *
 * `/v1` IS APPENDED HERE, so the value must not carry one. Measured 2026-08-19:
 * OpenRouter serves an Anthropic-shaped Messages API and the credential file's
 * `OPENROUTER_BASE_URL` is `https://openrouter.ai/api/v1` — the OpenAI-style
 * base, which lands on `/api/v1/v1/models` and answers 404, and the preflight
 * reports that as an invalid key. The value that works is
 * `ANTHROPIC_BASE_URL=https://openrouter.ai/api`, with the model named in
 * OpenRouter's namespace: `--model anthropic/claude-sonnet-5`.
 */
export const MODEL_HOST = process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com';
export const MODEL_PROBE_URL = `${MODEL_HOST}/v1/models?limit=1`;
/** The date the API requires on every request. A header, not a path segment. */
const ANTHROPIC_VERSION = '2023-06-01';

export const NO_KEY_MESSAGE =
  'ANTHROPIC_API_KEY is not set or is not valid. This script drives a real model on purpose —\n' +
  'a scripted stand-in would grade the harness rather than the tool descriptions, which is\n' +
  'what 327-mcp-eval.test.ts already does for free.\n' +
  '\n' +
  'To check everything except the model:  npx vite-node scripts/mcp-eval.ts --dry-run';

export type PreflightResult = { ok: true } | { ok: false; message: string };

export interface PreflightInput {
  apiKey: string | undefined;
  dryRun: boolean;
  /** Injected so a test never reaches the network. */
  fetchImpl?: typeof fetch;
}

/**
 * Answer whether this run can reach the model, before it costs anything.
 *
 * `--dry-run` needs no key and is answered without a request — it is the mode
 * that exists precisely for having no key.
 */
export async function preflightModelKey(input: PreflightInput): Promise<PreflightResult> {
  if (input.dryRun) return { ok: true };
  if (!input.apiKey) return { ok: false, message: NO_KEY_MESSAGE };

  const send = input.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await send(MODEL_PROBE_URL, {
      headers: { 'x-api-key': input.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
    });
  } catch (cause) {
    // A network failure is not a bad key, and saying it is would send an
    // operator to rotate a credential that was fine.
    return {
      ok: false,
      message: `${NO_KEY_MESSAGE}\n\nThe key could not be checked at all: ${String(cause)}`,
    };
  }
  if (res.ok) return { ok: true };

  // The vendor's own words, appended rather than paraphrased: `401
  // authentication_error` and `429 rate_limit_error` need different actions and
  // only the vendor knows which one this is.
  const detail = await res
    .json()
    .then((body: unknown) => {
      const type = (body as { error?: { type?: string } } | null)?.error?.type;
      return type ? `${res.status} ${type}` : String(res.status);
    })
    .catch(() => String(res.status));
  return { ok: false, message: `${NO_KEY_MESSAGE}\n\nThe model API answered: ${detail}` };
}
