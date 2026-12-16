import { CAPTURE_BUCKET } from './heatmap';
import { getMauticClient } from './mautic';
import { supabaseReplayStore } from './replay-store';

/**
 * The outside systems a GDPR erase reaches (admin A10; decisions §6.4). Each
 * is an interface so gdpr-run.ts can be tested with stubs and no network; the
 * real ones are built here from the environment and `fetch`.
 *
 * Every delete is idempotent: "already gone" (404, Stripe's resource_missing)
 * counts as done, so a re-run after a partial failure finishes the job.
 * `idempotencyKey` is the admin_audit intent row's id; Stripe takes it as the
 * Idempotency-Key header, the others have no such header and rely on the
 * delete itself being idempotent.
 */

export interface CallOutcome {
  ok: boolean;
  /** HTTP status, or null when the call never got an answer. */
  status: number | null;
  /** The thing was already gone. Counts as ok. */
  gone?: boolean;
  /** Short, never a credential and never a response body that could carry PII. */
  detail?: string;
}

export interface OutsideSystems {
  spider: {
    deleteRun(ws: string, runId: string, idempotencyKey: string): Promise<CallOutcome>;
    /** CVL-461 S41: every kept crawl summary of the tenant (DELETE /api/crawl/summaries). */
    eraseSummaries(ws: string, idempotencyKey: string): Promise<CallOutcome>;
  } | null;
  storage: {
    deleteObject(bucket: StorageBucket, path: string, idempotencyKey: string): Promise<CallOutcome>;
    /** Many objects, STORAGE_BULK a call; one outcome per path. A missing object is already gone (ok). */
    deleteObjects(bucket: StorageBucket, paths: readonly string[], idempotencyKey: string): Promise<CallOutcome[]>;
    /** Every object under `prefix`, at any depth. A bucket that does not exist yet is an empty list, not an error. */
    listPrefix(bucket: StorageBucket, prefix: string): Promise<{ ok: true; paths: string[] } | { ok: false; detail: string }>;
  } | null;
  stripe: { deleteCustomer(id: string, idempotencyKey: string): Promise<CallOutcome> } | null;
  mautic: {
    findContacts(email: string): Promise<{ ok: true; ids: number[] } | { ok: false; detail: string }>;
    deleteContact(id: number, idempotencyKey: string): Promise<CallOutcome>;
  } | null;
  gotrue: { deleteUser(id: string, idempotencyKey: string): Promise<CallOutcome> } | null;
}

/**
 * The private buckets an erase reaches. `screenshots` (0028) holds page
 * captures, found through screenshots.storage_path. `replays` (metering lane,
 * 0269) holds `<workspace_id>/<session_id>.json.gz`, rec1 recordings at
 * `rec/<workspace_id>/…` (rec-ingest.ts) and replay stylesheets at
 * `assets/<workspace_id>/…` (replay-assets.ts), found by listing all three
 * prefixes (REPLAY_PREFIXES). `reviews` (0489) holds `<workspace_id>/<review id>.pdf`,
 * found by listing that prefix. CVL-582 S17b: the cold events archive is per site,
 * `events/<workspace_id>/…` in the replays bucket (events-cold.ts), so an erase
 * reaches it with the workspace's other prefixes. (0269's all-sites day objects,
 * `events/<partition>/…`, were never written on production and are not per site.)
 */
export const ERASE_BUCKETS = { screenshots: CAPTURE_BUCKET, replays: 'replays', reviews: 'reviews' } as const;

/** Every prefix in the replays bucket that holds one workspace's objects (CVL-378). */
export const REPLAY_PREFIXES = (ws: string): string[] => [`${ws}/`, `rec/${ws}/`, `assets/${ws}/`, `events/${ws}/`];
export type StorageBucket = (typeof ERASE_BUCKETS)[keyof typeof ERASE_BUCKETS];

/** One listing page and one bulk delete: 1,000 is Storage's ceiling for both. */
const STORAGE_BULK = 1000;

/** The env names each system needs, for the "not configured" refusal. */
export const OUTSIDE_ENV = {
  spider: ['SEO_SPIDER_BASE_URL', 'SEO_SPIDER_CRAWLER_TOKEN'],
  storage: ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'],
  stripe: ['CVL_STRIPE_SECRET_KEY'],
  mautic: ['MAUTIC_URL', 'MAUTIC_ADMIN_USER', 'MAUTIC_ADMIN_PASSWORD'],
  gotrue: ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'],
} as const;

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

/** The spider's per-run delete, injected: the client lives in apps/web
 *  (seo-spider-client.mjs `spiderDeleteRun`), which packages/db does not import. */
export type SpiderDeleteRun = (env: Env, args: { ws: string; runId: string; reason?: string }) => Promise<{ status: number; body: unknown }>;
/** CVL-461 S41: the spider's tenant-wide summary erase, injected likewise (apps/web/seo-run-history.mjs). */
export type SpiderEraseSummaries = (env: Env, args: { ws: string }) => Promise<{ status: number; body: unknown }>;

async function answered(res: Response | null): Promise<CallOutcome> {
  if (!res) return { ok: false, status: null, detail: 'no answer' };
  if (res.ok) return { ok: true, status: res.status };
  if (res.status === 404) return { ok: true, status: 404, gone: true };
  return { ok: false, status: res.status, detail: `HTTP ${res.status}` };
}

export function outsideSystemsFromEnv(env: Env, deps: { fetch?: Fetch; spiderDeleteRun?: SpiderDeleteRun; spiderEraseSummaries?: SpiderEraseSummaries } = {}): OutsideSystems {
  const f = deps.fetch ?? fetch;
  const supabase = env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const stripeKey = env.CVL_STRIPE_SECRET_KEY?.trim();
  // CVL-461 S41: both spider calls or neither — a door that wired only the run delete would erase a tenant's runs and
  // then stop at its kept summaries; without both the spider reads as not configured, and an erase with spider work
  // refuses before it changes anything (scripts/erase-systems.ts wires both for every door).
  const spiderReady = Boolean(env.SEO_SPIDER_BASE_URL?.trim() && env.SEO_SPIDER_CRAWLER_TOKEN?.trim() && deps.spiderDeleteRun && deps.spiderEraseSummaries);
  const mautic = getMauticClient();

  return {
    spider: spiderReady
      ? {
        async deleteRun(ws, runId) {
          try {
            // CVL-461 S7: named in the crawler's deletion log.
            const res = await deps.spiderDeleteRun!(env, { ws, runId, reason: 'erasure' });
            if (res.status === 200) return { ok: true, status: 200 };
            if (res.status === 404) return { ok: true, status: 404, gone: true };
            return { ok: false, status: res.status, detail: `spider answered ${res.status}` };
          } catch (err) {
            return { ok: false, status: null, detail: err instanceof Error ? err.message : 'spider call failed' };
          }
        },
        async eraseSummaries(ws) {
          try {
            const res = await deps.spiderEraseSummaries!(env, { ws });
            if (res.status === 200) return { ok: true, status: 200 };
            return { ok: false, status: res.status, detail: `spider answered ${res.status}` };
          } catch (err) {
            return { ok: false, status: null, detail: err instanceof Error ? err.message : 'spider call failed' };
          }
        },
      }
      : null,
    storage: supabase && serviceKey
      ? {
        async deleteObject(bucket, path) {
          const encoded = path.split('/').map(encodeURIComponent).join('/');
          const res = await f(`${supabase}/storage/v1/object/${bucket}/${encoded}`, {
            method: 'DELETE',
            headers: { authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
          }).catch(() => null);
          return answered(res);
        },
        async deleteObjects(bucket, paths) {
          const out: CallOutcome[] = [];
          for (let i = 0; i < paths.length; i += STORAGE_BULK) {
            const batch = paths.slice(i, i + STORAGE_BULK);
            // DELETE /storage/v1/object/{bucket} {prefixes: names}: answers 200 with the objects it
            // removed; a name it did not find is simply absent, which for an erase is already gone.
            const res = await f(`${supabase}/storage/v1/object/${bucket}`, {
              method: 'DELETE',
              headers: { authorization: `Bearer ${serviceKey}`, apikey: serviceKey, 'content-type': 'application/json' },
              body: JSON.stringify({ prefixes: batch }),
            }).catch(() => null);
            const outcome = await answered(res);
            for (let k = 0; k < batch.length; k++) out.push(outcome);
          }
          return out;
        },
        async listPrefix(bucket, prefix) {
          // CVL-582 S4: the store's listing (list-v2, flat and recursive, paged by cursor: CVL-378's rec1
          // recordings sit four levels down), the one every reader uses.
          try {
            return { ok: true, paths: await supabaseReplayStore({ url: supabase, serviceRoleKey: serviceKey, fetchImpl: f, bucket }).list(prefix) };
          } catch (err) {
            // The store's message carries Storage's answer; only its status goes in `detail` (never a body).
            const message = err instanceof Error ? err.message : String(err);
            const status = /^storage list (\d+)/.exec(message)?.[1];
            // Storage answers a missing bucket with 400/404 and "Bucket not found".
            if (status === '404' || (status && /bucket not found/i.test(message))) return { ok: true, paths: [] };
            return { ok: false, detail: status ? `storage list ${bucket} answered ${status}` : 'storage list: no answer' };
          }
        },
      }
      : null,
    stripe: stripeKey
      ? {
        async deleteCustomer(id, idempotencyKey) {
          const res = await f(`https://api.stripe.com/v1/customers/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: { authorization: `Bearer ${stripeKey}`, 'idempotency-key': idempotencyKey },
          }).catch(() => null);
          return answered(res);
        },
      }
      : null,
    mautic: mautic
      ? {
        async findContacts(email) {
          const res = await mautic.findContactIdsByEmail(email);
          return res.ok ? { ok: true, ids: res.value } : { ok: false, detail: res.error };
        },
        async deleteContact(id) {
          const res = await mautic.deleteContact(id);
          if (res.ok) return { ok: true, status: 200 };
          if (/answered 404/.test(res.error)) return { ok: true, status: 404, gone: true };
          return { ok: false, status: null, detail: res.error.slice(0, 200) };
        },
      }
      : null,
    gotrue: supabase && serviceKey
      ? {
        async deleteUser(id) {
          const res = await f(`${supabase}/auth/v1/admin/users/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: { authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
          }).catch(() => null);
          return answered(res);
        },
      }
      : null,
  };
}
