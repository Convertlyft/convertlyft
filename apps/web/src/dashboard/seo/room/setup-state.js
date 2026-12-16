// CVL-500 B — where the SEO room opens, from the work the set-up does, as its own rows say it (GET /seo/room
// `markets`, `lastCrawl`, `setup`), never from the wizard's server step alone. Pure, so each state is unit-tested.
//
// Root cause it replaces: SeoRoom and RoomNav routed on `wizard.done` (wizard_done_at, or a chain run with status
// done), so a site whose setup Save had already started the crawl, and whose keywords and competitors were in, still
// opened on "Set up SEO 0/5" and was asked for its country again.

/**
 * The five steps (Site, Search Console, Crawl, Keywords, Competitors): done when its work is there, or when the owner
 * already went past it in the wizard (`wizard.step`, the server's last saved step).
 *  - Site: a market is set (the country is asked only when none is).
 *  - Search Console: connected, or skipped.
 *  - Crawl: a crawl of the site ran or is running (`lastCrawl`, CVL-500 A: not failed, not a re-check or free scan).
 *  - Keywords: keywords found for the market.  - Competitors: competitors in use.
 * `done`: the owner finished the wizard, or the crawl finished and keywords and competitors are in (Search Console is
 * then the Overview's own "Connect Search Console"), or every step is done. `first`: the first step still missing.
 */
export function setupProgress(room) {
  if (!room) return { done: true, steps: [true, true, true, true, true], count: 5, first: null };
  const step = Number(room.wizard?.step ?? 0);
  const s = room.setup ?? {};
  const crawl = room.lastCrawl?.status ?? null;
  const keywords = Number(s.keywords ?? 0);
  const competitors = Number(s.competitors ?? 0);
  const steps = [
    (room.markets ?? []).length > 0,
    Boolean(s.searchConsole) || step >= 2,
    crawl === 'running' || crawl === 'done' || step >= 3,
    keywords > 0 || step >= 4,
    competitors > 0 || step >= 5,
  ];
  const workDone = crawl === 'done' && keywords > 0 && competitors > 0;
  const missing = steps.findIndex((x) => !x);
  return {
    done: Boolean(room.wizard?.done) || workDone || missing < 0,
    steps,
    count: steps.filter(Boolean).length,
    first: missing < 0 ? null : missing + 1,
  };
}

/** The step after `step` (1–5) still missing, or null when none is: the wizard then hands over to the Overview. */
export function nextMissing(steps, step) {
  for (let i = step; i < steps.length; i += 1) if (!steps[i]) return i + 1;
  return null;
}

/**
 * Where Continue goes from `step`, or null to hand over to the Overview. `again`: the set-up was already done when the
 * wizard opened ("Set up SEO again"), so it walks every step in turn; otherwise the next missing one.
 */
export function nextStep(steps, step, again = false) {
  if (step >= steps.length) return null;
  return again ? step + 1 : nextMissing(steps, step);
}
