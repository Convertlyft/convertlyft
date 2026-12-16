import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDb } from '@convertlyft/db';
import { clientIp, rateLimit } from '../../../../lib/rate-limit';
import { trackerCacheTag } from '../../../../../../packages/db/src/cdn-purge';
import { replayAdmission } from '../../../../../../packages/db/src/usage-counters';
import { PAID_PLANS_OPEN } from '../../../../../../packages/db/src/paid-plans';

/**
 * CVL-357 (tracker v2 S8) — /tracker.js served with the workspace's config
 * BAKED IN (Plausible's serve-time template pattern; the PRD rejects
 * rybbit's blocking config fetch — zero extra roundtrips).
 *
 * A `beforeFiles` rewrite maps `/tracker.js` here, winning over the static
 * file in `public/` — so every existing snippet URL keeps working and the
 * committed artifact (which the CI drift gate guards) stays the single
 * source this route templates from.
 *
 * The request carries no workspace identity by default: bare `/tracker.js`
 * serves the sentinel untouched, which the tag parses to null — attribute-
 * only behaviour, byte-identical to before this route existed. A snippet
 * that wants server-driven config loads `/tracker.js?k=<public_key>`; the
 * cache key is the full URL, so workspace A's baked file can never serve
 * for workspace B (they are different URLs), and 300s max-age keeps a
 * settings toggle rolling out within minutes with no site edit.
 *
 * An unknown or revoked key serves the UNCONFIGURED file rather than an
 * error — a tag must never fail to load because a key rotated.
 */

const SENTINEL = '__CVL_CONFIG__';

// T4 (SPEED-SCALE-BUILD, tracking tag): two boots, each read and cached on its own — a shared slot
// (or a shared sentinel-quote guess) could hand one file the other's bytes and leave it unbaked.
//   tracker.js        LITE: no swap engine. The bare URL, unknown keys, and every workspace
//                     without live swaps.
//   tracker-swaps.js  FULL: the swap engine, pre-paint. Only when tracker_config.swaps exists —
//                     compileAndBake (packages/db/src/swaps.ts) removes that key when nothing is live.
// Each path is a literal `join(process.cwd(), 'public', '<file>')` so the deploy's file tracer
// bundles both (scripts/build-staging.mjs also lists both as required artifacts).
//
// THE PATH SHAPE IS LOAD-BEARING. Vercel's file tracer (@vercel/nft) only bundles a file it can
// resolve statically, so each artifact is read from its OWN literal list of `join(process.cwd(), …)`
// calls — the shape master has always used for tracker.js. Choosing between the two lists with a
// ternary traced NOTHING (measured with @vercel/nft 0.29.4, 2026-10-15): the deployed function would
// have had neither file. Do not "tidy" these two functions into one.
function firstReadable(paths: string[]): string | null {
  for (const p of paths) {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      /* try the next root */
    }
  }
  return null;
}
let lite: string | null = null;
let full: string | null = null;
function trackerSource(): string {
  // vitest runs from the repo root; the deployed function from apps/web.
  lite ??= firstReadable([join(process.cwd(), 'public', 'tracker.js'), join(process.cwd(), 'apps', 'web', 'public', 'tracker.js')]);
  if (lite === null) throw new Error('tracker.js artifact not found from ' + process.cwd());
  return lite;
}
/** The full boot for a workspace with live swaps — and, if that file is somehow missing from the
 *  deploy, the lite one: it still captures and still masks, where a 500 would load no tag at all. */
function fullSource(): string {
  full ??= firstReadable([join(process.cwd(), 'public', 'tracker-swaps.js'), join(process.cwd(), 'apps', 'web', 'public', 'tracker-swaps.js')]);
  if (full !== null) return full;
  console.error('tracker-swaps.js artifact not found — serving the lite boot (swaps will not run)');
  return trackerSource();
}
const hasLiveSwaps = (config: Record<string, unknown> | null): boolean => {
  const swaps = config?.swaps as { items?: unknown } | undefined;
  return Array.isArray(swaps?.items) && swaps.items.length > 0;
};

export const TRACKER_LOOKUPS_PER_IP_PER_MIN = 600;

export async function GET(req: Request): Promise<Response> {
  const headers = {
    'content-type': 'application/javascript; charset=utf-8',
    // Short enough that a settings toggle rolls out in minutes; SWR keeps
    // the CDN serving instantly while it revalidates.
    'cache-control': 'public, max-age=300, stale-while-revalidate=3600',
  };
  const src = trackerSource();
  const key = new URL(req.url).searchParams.get('k');
  if (!key) return new Response(src, { headers });

  let config: Record<string, unknown> | null = null;
  // G2 (SPEED-SCALE-BUILD): a keyed tag is cached at the CDN only, tagged with
  // its workspace, so a swap write (Pause included) drops it at once
  // (packages/db/src/cdn-purge.ts) and the next page view gets the new plan.
  // T1 (owner option A, 2026-10-15): the browser may run its cached copy at once while it
  // refreshes in the background (stale-while-revalidate), and revalidates with the ETag below —
  // so a returning visitor no longer downloads the render-blocking boot in full on every page
  // view. A Pause reaches them within one more page view (~60 s); the CDN purge is unchanged.
  let keyed: Record<string, string> = headers;
  // CVL-462 row 23 (NV-18): a random key or query string misses the CDN, so each was a database lookup. Past this many
  // lookups a minute from one address, the answer is the fail-closed tag (it sends nothing; see the catch below),
  // never cached, so the page still loads and the next view reads the site's settings. Not logged: a flood, not an
  // outage.
  if (!rateLimit(`tracker-k-ip|${clientIp(req)}`, TRACKER_LOOKUPS_PER_IP_PER_MIN).ok) {
    keyed = { 'content-type': headers['content-type'], 'cache-control': 'no-store' };
    config = { skip_paths: ['*'] };
  } else try {
    const db = await getDb();
    const found = await db.findWorkspaceByKey(key);
    // Public key only — a secret key has no business in a page's script src.
    if (found && found.keyType === 'public' && !found.revoked) {
      config = found.workspace.tracker_config ?? null;
      // CVL-388 (every visit recorded): a recording site's tag says so, so the boot preloads /rec.js and the replay
      // lane starts it with the page instead of after the config answer (visits under 3 s were mostly lost to that
      // wait). A hint, not the switch: the lane still reads the answer and stops, and /api/replay/rec answers END
      // when recording is off — so a CDN copy older than a switch-off costs one short upload, never a recording.
      const w = found.workspace as { replay_enabled?: boolean | null; ingest_disabled_at?: unknown };
      // Not for a paused site (the server ENDs its early uploads anyway; this saves the visitor the download).
      // Not when the site turned "Record every visit" down (capture-store.ts): then no visit is kept from its start.
      if (w.replay_enabled === true && !w.ingest_disabled_at && (config as { capture?: unknown } | null)?.capture !== 'problems') {
        // Only a preload hint: an admission that fails drops the hint and keeps this site's own config, so the
        // fail-closed branch below fires only when the site's rules could not be read at all (review).
        const admission = await replayAdmission(db.rawDriver() as never, found.workspace.id, { enforce: PAID_PLANS_OPEN }).catch(() => null);
        if (admission && admission.state !== 'paused') config = { ...(config ?? {}), rec: true };
      }
      keyed = {
        'content-type': headers['content-type'],
        'cache-control': 'public, max-age=0, stale-while-revalidate=60',
        'vercel-cdn-cache-control': 'public, max-age=300, stale-while-revalidate=3600',
        'vercel-cache-tag': trackerCacheTag(found.workspace.id),
      };
    }
  } catch (error) {
    // Loud on purpose: a lasting failure (a deploy without its database settings) stops collection on every keyed
    // site, by design (fail closed), and must never do so silently (review).
    console.error('[tracker] config lookup failed; serving the fail-closed tag:', error);
    // Any failure in the lookup block above = still a loading tag, never a broken load — but cached for seconds, not
    // the bare file's hour: untagged, no purge could reach it (CVL-400). A short CDN copy still
    // spares a struggling database one request per page view during an outage.
    keyed = { 'content-type': headers['content-type'], 'cache-control': 'public, max-age=0', 'vercel-cdn-cache-control': 'public, max-age=30' };
    // CVL-462 (owner decision A, 2026-10-23): FAIL CLOSED. With no config read, this site's own "pages to skip /
    // mask" rules are unknown, and the tag is their only enforcement — so the tag sends NOTHING: every page
    // matches skip_paths, which stops the tag before any event, recording or heatmap starts (tracker.ts).
    if (!config) config = { skip_paths: ['*'] };
  }
  if (!config) return answer(req, src, keyed);

  // T4: the full boot only for a workspace with live swaps; its own quote form is detected below.
  const boot = hasLiveSwaps(config) ? fullSource() : src;

  // The sentinel is a quoted string literal in the artifact; the replacement
  // must remain one. JSON.stringify twice: inner = the config as JSON, outer
  // = that JSON as a JS string literal (quotes and backslashes escaped).
  // ONE replace on whichever quote form the minifier emitted — replacing
  // both forms in sequence would let a config VALUE containing the sentinel
  // string corrupt the second pass.
  const lit = boot.indexOf(`'${SENTINEL}'`) !== -1 ? `'${SENTINEL}'` : `"${SENTINEL}"`;
  const baked = JSON.stringify(JSON.stringify(config));
  // A FUNCTION REPLACER, AND THAT IS THE WHOLE POINT OF THIS LINE.
  // `String.prototype.replace` with a string pattern interprets `$$`, `$&`,
  // `` $` `` and `$'` IN THE REPLACEMENT. `baked` is workspace data, so a config
  // VALUE containing `` $` `` spliced the artifact's own source INSIDE the JS
  // string literal — measured, not reasoned about: the served file came back
  // beginning `"use strict";(()=>{var ce=Object...` where the two characters
  // should have been. It is the one known way past the double JSON.stringify,
  // because both passes run before `replace` ever sees the string. A function
  // replacer is returned verbatim, with no dollar handling at all.
  return answer(req, boot.replace(lit, () => baked), keyed);
}

/**
 * T1: a keyed tag carries a strong ETag of exactly the bytes it serves, so the browser revalidates
 * with a 304 instead of downloading the render-blocking boot again. Any change to the baked plan
 * changes the bytes, so it changes the ETag — a browser can never keep an old plan past a refresh.
 * Only the workspace-keyed answer gets one (it is the one with a cache tag); the bare and
 * unknown-key answers keep their plain per-URL caching.
 */
function answer(req: Request, body: string, headers: Record<string, string>): Response {
  if (!headers['vercel-cache-tag']) return new Response(body, { headers });
  const etag = '"' + createHash('sha256').update(body).digest('hex').slice(0, 32) + '"';
  const withTag = { ...headers, etag };
  const sent = req.headers.get('if-none-match');
  // A weak form of our tag (W/"…", added by some proxies) names the same bytes.
  if (sent && sent.split(',').some((t) => t.trim().replace(/^W\//, '') === etag)) {
    return new Response(null, { status: 304, headers: withTag });
  }
  return new Response(body, { headers: withTag });
}
