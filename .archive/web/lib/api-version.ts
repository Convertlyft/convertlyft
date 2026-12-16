import { createHash } from 'node:crypto';
import { compareVersions, readChangelogDir } from './changelog-dir.mjs';
import { PAT_ROUTES } from './pat-routes';

/**
 * CVL-189 — the API's own version, and the machine-readable record of what
 * changed at each one.
 *
 * WHY A VERSION AT ALL, when this API has one deployment and no branches: the
 * reader is a program. A program that read `llms.txt` last week has no way to
 * notice the endpoint table moved under it unless something it can compare
 * says so. `Convertlyft-API-Version` on the three documents a program reads —
 * `llms.txt`, `llms-full.txt` and the capabilities manifest — is that
 * something, and it costs one header.
 *
 * CVL-466 (2026-10-23): it is on EVERY /api response, refusals included, as
 * llmsTxt() in distribution.ts (served at /api/public/llms) promises. One vercel.json rule (`/api/:path*`) carries it, stamped
 * with this constant's value by scripts/build-staging.mjs at deploy time —
 * scripts/api-version-header.mjs says why there and not in code. llms-full.txt,
 * the capabilities manifest, openapi.json, /api/skills and the MCP door also
 * set it themselves; that is the same value, never a second one. (The static
 * /llms.txt is a file, not an /api answer, and carries none.) Before CVL-466 the move to the staging/
 * build had dropped it from everything but those (CVL-266 recorded that state
 * as the design; it was the regression). The header names the version that
 * was deployed, which is all it can honestly date: whether a given route is
 * deployed is still the manifest's 200-or-404.
 *
 * THE VERSION IS A DATE, NOT SEMVER. Semver's promise is that a major bump
 * breaks you and a minor one does not, and keeping that promise needs two
 * versions servable at once. This API serves exactly one. A date says what a
 * date can say — when the contract last moved — and claims nothing else.
 */

export interface ApiChange {
  version: string;
  /**
   * The contract fingerprint as of this version. The NEWEST entry's must equal
   * what the code computes today; older entries are history and are never
   * recomputed.
   */
  fingerprint: string;
  /** What moved, in the terms a caller would notice it. */
  changes: readonly string[];
}

/**
 * A fingerprint of the contract a caller builds against: every PAT-reachable
 * route, its method, the scopes it demands, and what it does with a time
 * range. That is exactly `docs/API.md` §6, derived from the same table the
 * settings page and `213-pat-route-allowlist` already read, so there is no
 * second list to keep in step.
 *
 * WHAT IS DELIBERATELY NOT IN IT: the MCP tool catalogue. A tool ADDS a
 * capability rather than moving an existing promise, the catalogue is under
 * active extension by CVL-182, and the MCP door already carries its own
 * version — the spec revision it reports on `initialize`. Folding the tools in
 * would make this gate fire on every tool anyone adds, and a gate that fires
 * on everything is a gate people learn to re-baseline without reading.
 *
 * A HASH, NOT THE TEXT. The text is ~2 KB and pasting it into a changelog
 * entry by hand is how a gate gets defeated with a copy-paste. `363` prints
 * the full contract in its failure message instead, so the person who trips it
 * still sees which line moved.
 */
export function contractFingerprint(): string {
  const lines = PAT_ROUTES.map(
    (r) => `${r.method} ${r.path} [${[...r.scopes].sort().join(' ')}] ${r.window}`,
  ).sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
}

/**
 * CVL-388 (2026-10-19): ONE FILE PER ENTRY, `lib/changelog/<version>.json`. Every contract PR used to insert at
 * the top of one array here, so each changelog merge put every other open changelog PR in a textual conflict and a
 * rebase plus a full CI run. A new entry is now a new file. `note` is the entry's history for a reader of the repo;
 * it is not served, and the loader drops it.
 *
 * The esbuild bundles that serve production (scripts/build-staging.mjs) carry no files: they inline the directory
 * as __CVL_CHANGELOG__ at build time. Everything run from a checkout (vitest, vite-node scripts, Railway) reads it.
 */
declare const __CVL_CHANGELOG__: readonly ApiChange[] | undefined;

/** Newest first. */
export const API_CHANGELOG: readonly ApiChange[] =
  typeof __CVL_CHANGELOG__ !== 'undefined' ? __CVL_CHANGELOG__ : readChangelogDir();

/*
 * WHY THE 2026-08-19 ENTRY WAS AMENDED RATHER THAN FOLLOWED BY A NEW ONE, and
 * why that reasoning EXPIRED on the same day it was written.
 *
 * The rule beside `ApiChange` is that an entry records what a DEPLOYED version
 * promised, so rewriting it makes older claims unverifiable. When this comment
 * was first written, 2026-08-19 had never been deployed — production answered
 * 404 on https://convertlyft.example/llms.txt — so there was no older claim to make
 * unverifiable and amending was correct.
 *
 * IT IS DEPLOYED NOW, measured rather than assumed (CVL-199, 2026-08-19):
 *
 *   GET https://convertlyft.example/llms.txt          200
 *   Convertlyft-Api-Version: 2026-08-19
 *
 * So the entry is no longer a draft, and CVL-199's contract change is APPENDED
 * above it. This paragraph is kept rather than deleted because the reasoning is
 * still the right reasoning — it is the FACT under it that moved, and that is
 * the whole point of the probe: the answer to "amend or append" is a header, not
 * a memory.
 *
 * CVL-388 (2026-10-19): that test failed three times in one night (#984, #991, #1013). A PR cannot know what a
 * deploy of an older sha is serving, so "amend if unserved" kept editing served entries. THE RULE NOW: never
 * edit an entry that is on master; every PR that changes the contract ADDS its own file, lib/changelog/<version>.json, versioned
 * max(today UTC, the top entry's date) + ".N", N one more than any entry already on that date (2026-10-27.1,
 * 2026-10-27.2, …). changelog-served-pins.test.ts fails on any edit of an entry master already has.
 */

export const API_VERSION = API_CHANGELOG[0]!.version;

export { compareVersions, readChangelogDir };

/** The whole changelog as a caller reads it, plus the version it is at. */
export function changelogDocument(): { version: string; changelog: readonly ApiChange[] } {
  return { version: API_VERSION, changelog: API_CHANGELOG };
}
