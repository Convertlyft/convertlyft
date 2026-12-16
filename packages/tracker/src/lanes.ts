/**
 * The two optional capture lanes — session replay and the pointer heatmap.
 *
 * Both lanes are separate artifacts on purpose: a page that is not recorded
 * downloads nothing at all, and the main tag stays under its size ceiling
 * whatever these two grow into. Lifted out of `tracker.ts` in CVL-317.
 *
 * E2 (SPEED-SCALE-BUILD): RECORDING IS ON FROM THE SERVER. The workspace's
 * switch (`workspaces.replay_enabled`) reaches the tag — baked into a keyed tag
 * (`__cvlB.cfg.replay`), else read from the config endpoint (one cached request
 * a visitor a day) — so a site records with the snippet it already has. The
 * site's own `data-cvl-replay` still wins both ways. Whether this visitor is
 * recorded (switch, the server's pause or spread, the sample) is decided HERE,
 * before the recorder downloads. The visual flag is retired: recordings show
 * the real page, with typed values hidden and personal data masked.
 */

import { ver } from './ver';
import type { RecDecision } from './rec';
import { heatmapWanted, readCache, replayWanted, resolveSiteConfig, sampled, type ConfigStore, type SiteConfig, effectiveReplayRate } from './site-config';

export interface LaneOptions {
  script: Element;
  scriptOrigin: string;
  workspaceKey: string;
  sessionId: () => string;
  visitorId: string;
  /** BUG-20: the tag's compiled mask_paths rewrite, so the lanes report the
   *  configured pattern instead of a sensitive route's concrete path. */
  maskPath?: (p: string) => string;
  /** CVL-462 D31: the tag's compiled Pages to skip test, so no lane sends from a skipped page. */
  skip?: (p: string) => boolean;
}

/** How long the replay lane waits for the server's switch when the snippet does not decide. */
const SERVER_SWITCH_WAIT_MS = 15_000;

/** Load a lane artifact and hand it its config once it is on the page. */
function loadLane(scriptOrigin: string, file: string, global: string, config: () => Promise<Record<string, unknown>>): void {
  try {
    const el = document.createElement('script');
    el.src = scriptOrigin + file + ver(file); // T3: ?v=<content hash>, immutable at the edge
    el.async = true;
    el.onload = () => {
      // The config may still be in flight when the artifact lands; starting is
      // what waits, not the download. A lane that throws here is a lane that
      // does not start — it is never a page that breaks.
      config()
        .then((cfg) => {
          try {
            (window as unknown as Record<string, ((c: Record<string, unknown>) => void) | undefined>)[global]?.(cfg);
          } catch {
            /* a lane never breaks the page it observes */
          }
        })
        .catch(() => {
          /* same */
        });
    };
    document.head.appendChild(el);
  } catch {
    /* nor does failing to load it */
  }
}

/**
 * Session replay. The config is read first (from the visitor's cache after the
 * first page), so a visitor who is not recorded never downloads the recorder.
 */
export function startReplayLane(opts: LaneOptions, storage: ConfigStore | null, baked: boolean | null = null, recHint = false): void {
  const { script, scriptOrigin, workspaceKey, sessionId, visitorId, maskPath, skip } = opts;
  const attribute = script.getAttribute('data-cvl-replay');
  // A switch the server baked OFF, or a site that opted out: nothing to ask.
  if (attribute === 'false' || (attribute !== 'true' && baked === false)) return;
  const siteRate = Number(script.getAttribute('data-cvl-replay-rate') || '1') || 0;

  // CVL-388 (every visit recorded; visits under 3 s were mostly lost to the wait): when the keyed tag says this site
  // records (`rec`, baked by the serve route) or this visitor's cached answer does, /rec.js loads NOW and starts kept,
  // uploading with `m=all&v=` so the server is the authority (it ENDs a paused site or a visitor outside its sample).
  // The config answer only stops it. A visitor the site's own data-cvl-replay-rate leaves out is held lean in memory
  // until the answer (rec.ts RecDecision).
  // CVL-473: data-cvl-replay="true" with no cached answer starts here too. It used to wait 1.5 s for the answer and,
  // [removed when published: a note that named a real site or a private business detail]
  // those 1-event captures. No answer is not a recorder: here the answer only stops it.
  const cached = storage ? readCache(storage, workspaceKey, Date.now()) : null;
  if (recHint || (attribute === 'true' && !cached) || (cached?.replayOn === true && cached.recorder === 'rec' && cached.replayState !== 'paused' && cached.everyVisit)) {
    const session = sessionId();
    const decision = (async (): Promise<RecDecision> => {
      const remote = typeof fetch === 'function' ? await resolveSiteConfig({
        origin: scriptOrigin, workspaceKey, fetcher: fetch, now: () => Date.now(),
        storage: storage ?? { getItem: () => null, setItem: () => undefined },
        timeoutMs: SERVER_SWITCH_WAIT_MS, // CVL-473: the recorder is already running; giving up early only loses the visit
      }) : null;
      // No answer is not a yes (as on the config-first path): nothing is sent.
      if (!remote || !replayWanted(attribute, baked, remote) || remote.recorder !== 'rec' || remote.replayState === 'paused') return 'off';
      // Owner 2026-10-20: "Record every visit" turned down — lean: only a visit that matters is kept.
      return remote.everyVisit && sampled(visitorId, effectiveReplayRate(siteRate, remote)) ? 'keep' : 'lean';
    })().catch((): RecDecision => 'off');
    const sample = sampled(visitorId, siteRate);
    const upload = `${scriptOrigin}/api/replay/rec?k=${encodeURIComponent(workspaceKey)}&s=${encodeURIComponent(session)}`
      + (sample ? `&m=all&v=${encodeURIComponent(visitorId)}` : '');
    loadLane(scriptOrigin, '/rec.js', '__cvlRecStart', async () => ({ upload, session, maskPath, skip, decision, sample }));
    return;
  }

  void (async (): Promise<void> => {
    let remote: SiteConfig | null = null;
    // No storage (a browser refusing it) costs a request per pageview, which
    // is the correct trade against not honouring the owner's switch at all.
    if (typeof fetch === 'function') {
      remote = await resolveSiteConfig({
        origin: scriptOrigin,
        workspaceKey,
        storage: storage ?? { getItem: () => null, setItem: () => undefined },
        fetcher: fetch,
        now: () => Date.now(),
        // E2: with no data-cvl-replay="true" the server's answer is the only switch, and giving up
        // after the default 1.5 s meant no recorder for the page (measured on prod 2026-10-13: the
        // config took 1.9–5.9 s on a slow connection). The lane holds nothing up, so it waits.
        ...(attribute === 'true' ? {} : { timeoutMs: SERVER_SWITCH_WAIT_MS }),
      });
    }
    // CVL-473: no answer (timeout, 503, no fetch) loads no recorder.
    if (!remote || !replayWanted(attribute, baked, remote)) return;
    // Owner lock 2026-08-14: every visitor of a recorded site; a site can still
    // dial itself down with data-cvl-replay-rate. 0267: the server's state
    // dials it down too — Free's monthly spread, or a pause past the plan.
    const sampleRate = effectiveReplayRate(siteRate, remote);
    // E4/E3: a site on the new recorder loads /rec.js for every visitor it may keep —
    // lean until an error, a frustration, a key page or the sample keeps the visit.
    // Paused (rate 0) loads nothing.
    if (remote?.recorder === 'rec') {
      if (remote.replayState === 'paused') return;
      const session = sessionId();
      const upload = `${scriptOrigin}/api/replay/rec?k=${encodeURIComponent(workspaceKey)}&s=${encodeURIComponent(session)}`;
      loadLane(scriptOrigin, '/rec.js', '__cvlRecStart', async () => ({ upload, session, sample: remote.everyVisit && sampled(visitorId, sampleRate), maskPath, skip })); // BUG-20, CVL-462
      return;
    }
    // CVL-582 S11: the legacy /replay.js recorder is retired; an answer that does not name the rec1 recorder records
    // nothing (the server has named it for every site since 2026-10-13, tracker-config.mjs).
  })().catch(() => {
    /* a lane never breaks the page it observes */
  });
}

/**
 * The pointer heatmap. Owner bug 10-19 (QA-105): the site's data-cvl-heatmap still wins both ways, and without it the
 * workspace's switch in Settings decides (the config endpoint, the same cached answer the replay lane reads), at the
 * [removed when published: a note that named a real site or a private business detail]
 */
export function startHeatmapLane(opts: LaneOptions, storage: ConfigStore | null = null): void {
  const { script, scriptOrigin, workspaceKey, sessionId, visitorId, maskPath, skip } = opts;
  const attribute = script.getAttribute('data-cvl-heatmap');
  if (attribute === 'false') return;
  const load = (sampleRate: number) => loadLane(scriptOrigin, '/heatmap.js', '__cvlHeatmap', async () => ({
    endpoint: scriptOrigin + '/api/heatmap/ingest',
    workspaceKey,
    sessionId,
    sampleRate,
    visitorId,
    maskPath, // BUG-20
    skip, // CVL-462
    gzip: true, // CVL-499 S3
  }));
  // Pane 5 (PRE-PASS #1057): loading heatmap.js is what gives this visitor's clicks their position (__cvlSpot), so an
  // unsampled visitor must not load it at all: the points and the click rollup are then the same 1-in-N sample.
  if (attribute === 'true') {
    const rate = Number(script.getAttribute('data-cvl-heatmap-rate') || '1') || 0;
    if (sampled(visitorId, rate)) load(rate);
    return;
  }
  void (async (): Promise<void> => {
    if (typeof fetch !== 'function') return;
    const remote: SiteConfig | null = await resolveSiteConfig({
      origin: scriptOrigin,
      workspaceKey,
      storage: storage ?? { getItem: () => null, setItem: () => undefined },
      fetcher: fetch,
      now: () => Date.now(),
      timeoutMs: SERVER_SWITCH_WAIT_MS,
    });
    if (heatmapWanted(attribute, remote) && remote && sampled(visitorId, remote.heatmapRate)) load(remote.heatmapRate);
  })().catch(() => {
    /* a lane never breaks the page it observes */
  });
}
