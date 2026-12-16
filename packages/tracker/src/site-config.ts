/**
 * CVL-317 — what the tag is allowed to record, decided by the workspace.
 *
 * THE BUG THIS EXISTS TO FIX. Visual replay had two switches that never met.
 * The server had `workspaces.replay_visual_enabled`: the ingest read it to
 * decide what to ACCEPT, and the dashboard read it to decide what to DISPLAY.
 * The browser had `data-cvl-replay-visual` on the script element. Only the
 * second one changed what was recorded, and it could only be set by the site
 * owner hand-editing their snippet. So turning the switch on inside
 * Convertlyft did nothing observable, forever, and the evidence was exact:
 * [removed when published: a note that named a real site or a private business detail]
 * flag TRUE and 2,165 stored chunks between them, of which zero carried a
 * stylesheet. Every playback fell to the structural outline — which is what
 * the owner was reading as "nothing has arrived".
 *
 * So the tag asks the server what this workspace turned on, instead of being
 * told by markup nobody edits.
 *
 * THE RULES, and they are all fail-safe rather than fail-open:
 *
 *  - A config we could not read is NOT a config that says yes. Every failure
 *    path — 404, 500, offline, timeout, junk body — returns null, and the
 *    caller falls back to the script attribute, which is what the tag did
 *    before this file existed. Nothing here can turn capture ON by accident.
 *  - The answer is cached per visitor, per workspace, for `CONFIG_TTL_MS`, so
 *    this costs one small request a visitor a day and not one a pageview.
 *    A FAILURE is never cached: the endpoint does not exist on a deployment
 *    that has not shipped it yet, and caching that would make the switch dead
 *    for a day after it starts working.
 *  - It is time-boxed. A slow or hanging endpoint must not hold up the
 *    recording; past `timeoutMs` the tag stops waiting and records as before.
 *  - It sends the PUBLIC workspace key and nothing else — no cookies, no
 *    credentials, no visitor id. The key is already printed in the snippet on
 *    every page of the site, so this request tells the server nothing it could
 *    not already read from the page that made it.
 */

/** What the server is allowed to tell the tag. */
export interface SiteConfig {
  /** E2 (SPEED-SCALE-BUILD): the workspace's recording switch
   *  (`workspaces.replay_enabled`), so a site records with the snippet it
   *  already has. null = the server did not say (an older server): not on.
   *  The visual flag this replaced is retired — recordings show the real page. */
  replayOn: boolean | null;
  /** E4: which recorder this site runs — 'rec' (our Clarity fork, /rec.js) or
   *  'legacy' (/replay.js). Anything else, or nothing, is 'legacy'. */
  recorder: 'rec' | 'legacy';
  /** 0267: whether this site's visitors are recorded right now — every one,
   *  a share of them (Free's monthly spread), or none (paused past the plan's
   *  limits). Absent on an older server: on. */
  replayState: ReplayState;
  /** The share of visitors recorded when sampled, 0–1. */
  replayRate: number;
  /** Owner 2026-10-20 "Record every visit": true unless the site turned it down ('problems_only'); then only a
   *  visit with an error, a rage or dead click, a form left or a key page is kept. Absent on an older server: true. */
  everyVisit: boolean;
  /** Owner bug 10-19 (QA-105): the workspace's heatmap switch (`workspaces.heatmap_enabled`), so a site captures click
   *  positions with the snippet it already has. null = the server did not say: not on. */
  heatmapOn: boolean | null;
  /* [removed when published: a note that named a real site or a private business detail] */
  heatmapRate: number;
}

/** The heatmap block of a config body (`{ on, rate }`) or a cache entry (`{ heatmapOn, heatmapRate }`). */
export function heatmapFrom(v: unknown): { heatmapOn: boolean | null; heatmapRate: number } {
  const h = v && typeof v === 'object' ? (v as { on?: unknown; rate?: unknown; heatmapOn?: unknown; heatmapRate?: unknown }) : {};
  const on = h.on ?? h.heatmapOn;
  const rate = h.rate ?? h.heatmapRate;
  return { heatmapOn: typeof on === 'boolean' ? on : null, heatmapRate: typeof rate === 'number' && rate >= 0 && rate <= 1 ? rate : 0 };
}

/** Whether this page captures click positions: the site's own data-cvl-heatmap wins both ways, else the server's switch. */
export function heatmapWanted(attribute: string | null, config: SiteConfig | null): boolean {
  if (attribute === 'true') return true;
  if (attribute === 'false') return false;
  return config?.heatmapOn === true;
}

export type ReplayState = 'on' | 'sampled' | 'paused';

/** The replay block of a config body or a cache entry, fail-safe: anything
 *  unreadable is 'on' at 1 — the rate the lane used before 0267 existed. */
export function replayFrom(v: unknown): { replayState: ReplayState; replayRate: number; everyVisit: boolean } {
  const r = v && typeof v === 'object' ? (v as { state?: unknown; rate?: unknown; replayState?: unknown; replayRate?: unknown; capture?: unknown; everyVisit?: unknown }) : {};
  const everyVisit = r.capture !== 'problems_only' && r.everyVisit !== false;
  const rawState = r.state ?? r.replayState;
  const state: ReplayState = rawState === 'sampled' || rawState === 'paused' ? rawState : 'on';
  const rawRate = r.rate ?? r.replayRate;
  const rate = typeof rawRate === 'number' && rawRate >= 0 && rawRate <= 1 ? rawRate : state === 'paused' ? 0 : 1;
  return { replayState: state, replayRate: state === 'paused' ? 0 : state === 'on' ? 1 : rate, everyVisit };
}

/** What the replay lane records at: the site's own attribute, dialled down by
 *  the server's state. Paused records nothing; sampled takes the smaller of the
 *  two; on leaves the attribute alone. No config (an old server, a failed
 *  fetch) changes nothing. */
export function effectiveReplayRate(attributeRate: number, config: SiteConfig | null): number {
  if (!config) return attributeRate;
  if (config.replayState === 'paused') return 0;
  if (config.replayState === 'sampled') return Math.min(attributeRate, config.replayRate);
  return attributeRate;
}

/** One request per visitor per workspace per day — for a NO. */
export const CONFIG_TTL_MS = 24 * 60 * 60 * 1000;
/** BUG-37: a YES is re-checked hourly. The cache has no invalidation path, so
 *  turning visual replay OFF used to leave returning visitors capturing full
 *  page text for up to a day — while ingest refused their chunks, so those
 *  sessions also recorded nothing. One extra GET per hour is cheap against a
 *  day of capture the owner revoked. */
export const CONFIG_TTL_ON_MS = 60 * 60 * 1000;

/** Where the tag asks. Under `/api/public/` because that surface is already
 *  unauthenticated and already exempt from the preview password wall. */
export const CONFIG_PATH = '/api/public/tracker-config';

const DEFAULT_TIMEOUT_MS = 1_500;

/* [removed when published: a note that named a real site or a private business detail] */
export const cacheKey = (workspaceKey: string): string => `cvl_cfg_${workspaceKey}`;

/** The narrow slice of Storage this file uses — so a test can pass a Map. */
export interface ConfigStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Read the server's answer, or null.
 *
 * Null covers every uninteresting case identically — absent, expired, junk,
 * or a storage that throws (Safari private mode does, on both accessors) —
 * because the caller does exactly the same thing in all of them: ask again.
 */
export function readCache(store: ConfigStore, workspaceKey: string, now: number): SiteConfig | null {
  try {
    const raw = store.getItem(cacheKey(workspaceKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: unknown; v?: unknown };
    if (typeof parsed.at !== 'number') return null;
    const v = parsed.v as { replayOn?: unknown } | undefined;
    if (!v || typeof v !== 'object') return null;
    const on = typeof v.replayOn === 'boolean' ? v.replayOn : null;
    // Pane 5 (PRE-PASS #1057): an entry written before the heatmap switch existed is a miss, not a cached "no" —
    // a returning visitor would otherwise wait up to a day to start capturing.
    if (!('heatmapOn' in v)) return null;
    // BUG-37: a cached YES expires hourly; a NO keeps the daily cadence.
    if (now - parsed.at >= (on ? CONFIG_TTL_ON_MS : CONFIG_TTL_MS)) return null;
    return { replayOn: on, recorder: (v as { recorder?: unknown }).recorder === 'rec' ? 'rec' : 'legacy', ...replayFrom(v), ...heatmapFrom(v) };
  } catch {
    return null;
  }
}

export function writeCache(store: ConfigStore, workspaceKey: string, config: SiteConfig, now: number): void {
  try {
    store.setItem(cacheKey(workspaceKey), JSON.stringify({ at: now, v: config }));
  } catch {
    /* a browser that refuses storage just pays for the request again */
  }
}

/**
 * The response body, read strictly.
 *
 * `visual` must be the boolean `true` — not `"true"`, not `1`. A flag that
 * decides whether a page's own text is captured is not the place to be
 * generous about types, and a server sending the wrong shape is a server we
 * would rather ignore than guess at.
 *
 * Returns null when the body is not an object at all, which is the difference
 * between "the workspace says no" and "that was not an answer" — only the
 * second one lets the script attribute have the last word.
 */
export function parseConfig(body: unknown): SiteConfig | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const replay = (body as { replay?: unknown }).replay;
  const on = replay && typeof replay === 'object' ? (replay as { on?: unknown }).on : undefined;
  const recorder = replay && typeof replay === 'object' && (replay as { recorder?: unknown }).recorder === 'rec' ? 'rec' : 'legacy';
  return { replayOn: typeof on === 'boolean' ? on : null, recorder, ...replayFrom(replay), ...heatmapFrom((body as { heatmap?: unknown }).heatmap) };
}

/**
 * E2: whether this page is recorded. The site's own `data-cvl-replay` wins
 * both ways ("true" records, "false" never does); otherwise the switch baked
 * into a keyed tag, then the one fetched from the config endpoint. Nobody
 * saying anything is not a yes.
 */
export function replayWanted(attribute: string | null, baked: boolean | null, config: SiteConfig | null): boolean {
  if (attribute === 'true') return true;
  if (attribute === 'false') return false;
  if (baked !== null) return baked;
  return config?.replayOn === true;
}

/** Sticky per-visitor sampling: the same visitor is in or out on every page. */
export function sampled(visitorId: string, rate: number): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  let h = 2166136261;
  for (let i = 0; i < visitorId.length; i++) {
    h ^= visitorId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000 < rate;
}

export interface ResolveOptions {
  /** Where the tag was served from — the same origin the ingest lives on. */
  origin: string;
  workspaceKey: string;
  storage: ConfigStore;
  fetcher: typeof fetch;
  now: () => number;
  timeoutMs?: number;
}

/**
 * The workspace's answer, from cache or from the server, or null.
 *
 * Null means "we do not know", never "no" — see the file header. The caller
 * treats it as "keep doing what the markup said", which is the behaviour every
 * existing site already has, so shipping this changes nothing until the
 * endpoint answers.
 */
/** QA-105: the replay and heatmap lanes ask at the same moment; one request per page answers both. */
const inFlight = new Map<string, Promise<SiteConfig | null>>();

export async function resolveSiteConfig(opts: ResolveOptions): Promise<SiteConfig | null> {
  const { workspaceKey, storage, now } = opts;
  const cached = readCache(storage, workspaceKey, now());
  if (cached) return cached;
  const pending = inFlight.get(workspaceKey);
  if (pending) return pending;
  const asked = askSiteConfig(opts);
  inFlight.set(workspaceKey, asked);
  try {
    return await asked;
  } finally {
    inFlight.delete(workspaceKey);
  }
}

async function askSiteConfig(opts: ResolveOptions): Promise<SiteConfig | null> {
  const { origin, workspaceKey, storage, fetcher, now } = opts;

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });

  const ask = (async (): Promise<SiteConfig | null> => {
    try {
      const res = await fetcher(`${origin}${CONFIG_PATH}?k=${encodeURIComponent(workspaceKey)}`, {
        credentials: 'omit',
        // The key is public and the answer is not personal, so this is a plain
        // cacheable GET — a CDN in front of it is a feature, not a leak.
        method: 'GET',
      });
      if (!res || !res.ok) return null;
      const parsed = parseConfig(await res.json());
      if (parsed) writeCache(storage, workspaceKey, parsed, now());
      return parsed;
    } catch {
      return null;
    }
  })();

  try {
    return await Promise.race([ask, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
