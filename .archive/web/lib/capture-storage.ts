/**
 * CVL-71 / S8 — short-lived, workspace-scoped URLs for a PRIVATE capture.
 *
 * The screenshots bucket has no public URL (migration 0028 asserts
 * `public = false` on every run). A customer's page capture can show a logged-in
 * checkout, a draft price, an internal banner — publishing it behind a
 * guessable path would leak all of that to anyone who guessed the workspace id.
 *
 * So the only way a capture reaches a browser is this: the auth-gated heatmap
 * report API reads a row it has already scoped to the caller's workspace, and
 * signs THAT row's storage key for a few minutes. The key itself is
 * workspace-prefixed (see storageKey), so a signature can never be re-pointed
 * at another tenant by editing the path.
 *
 * Raw fetch against the Storage REST API rather than @supabase/supabase-js —
 * the same choice lib/auth-provider.ts makes against GoTrue, and for the same
 * reason: one HTTP call does not justify an SDK.
 */
// Enforces the claim the comment above makes. `server-only` resolves to an
// empty module in Next's server layer (route handlers) and throws anywhere
// else, so an accidental import from a client component is a build failure
// rather than a service-role key shipped to a browser.
import 'server-only';
import { CAPTURE_BUCKET } from '@convertlyft/db';

/** The private bucket the cron writes to and this module signs out of — named
 *  once, in the db package, so a rename cannot half-land across the two. */
export { CAPTURE_BUCKET };

/**
 * How long a signed capture URL lives.
 *
 * Long enough to load a dashboard panel and switch device tabs, short enough
 * that a URL copied out of devtools and pasted into a chat is dead before
 * anyone opens it.
 */
export const CAPTURE_URL_TTL_SECONDS = 300;

export interface CaptureSigner {
  /** A short-lived URL for one object, or null when none can be issued. */
  sign(storagePath: string): Promise<string | null>;
}

function supabaseSigner(baseUrl: string, serviceRoleKey: string): CaptureSigner {
  return {
    async sign(storagePath) {
      try {
        const res = await fetch(
          `${baseUrl}/storage/v1/object/sign/${CAPTURE_BUCKET}/${storagePath}`,
          {
            method: 'POST',
            signal: AbortSignal.timeout(10_000), // CVL-400
            headers: {
              'content-type': 'application/json',
              apikey: serviceRoleKey,
              authorization: `Bearer ${serviceRoleKey}`,
            },
            body: JSON.stringify({ expiresIn: CAPTURE_URL_TTL_SECONDS }),
          },
        );
        if (!res.ok) return null;
        const body = (await res.json()) as { signedURL?: string; signedUrl?: string };
        const signed = body.signedURL ?? body.signedUrl;
        // The API answers with a path ("/object/sign/..."), not an absolute URL.
        return signed ? `${baseUrl}/storage/v1${signed}` : null;
      } catch {
        return null;
      }
    },
  };
}

/** No Supabase configured (local dev, tests): nothing can be signed, and the
 *  report API says so rather than handing the panel a URL that 404s. */
const unavailableSigner: CaptureSigner = {
  async sign() {
    return null;
  },
};

const GLOBAL_KEY = '__convertlyftCaptureSigner__';
const g = globalThis as Record<string, unknown>;

/** Test seam: inject a signer (pass null to restore selection by env). */
export function setCaptureSignerForTesting(signer: CaptureSigner | null): void {
  if (signer) g[GLOBAL_KEY] = signer;
  else delete g[GLOBAL_KEY];
}

export function getCaptureSigner(): CaptureSigner {
  const injected = g[GLOBAL_KEY] as CaptureSigner | undefined;
  if (injected) return injected;
  const url = process.env.SUPABASE_URL;
  // The service-role key never reaches the browser: this module is imported
  // only by the route handler, and the value is a server-side env var with no
  // NEXT_PUBLIC_ prefix.
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (url && serviceRoleKey) return supabaseSigner(url.replace(/\/$/, ''), serviceRoleKey);
  return unavailableSigner;
}
