// C7 (docs/design/SPEED-SCALE-BUILD.md): A BROWSER THAT WAS SIGNED IN LAST
// TIME DOES NOT WAIT. The session check, the dashboard chunk and the first
// reads (dashboard/startup.js) leave together instead of one after another.
// Only with the hint (boot-hint.js): a first visit or a signed-out browser
// still sends the session check alone, so the sign-in screen asks for nothing
// it would be refused (MVP S1).
//
// Call it as the session check starts; it returns the step for the check's
// answer, which passes the session through. Nobody in: the hint is dropped and
// every answer the early reads brought is forgotten, so none outlives the gate.
import { forgetBoot, readBootHint } from './boot-hint';
import { parseRoute } from '../dashboard/internals/route';

const BOOT_CTX = { defaultWs: null, workspaceIds: [] };

export function startEarly() {
  const hint = readBootHint();
  const startup = hint
    ? (import('../dashboard/Dashboard').catch(() => {}),
      // C5: Home's chart is its own chunk; on Home it leaves in this same
      // round, so it is here when the numbers are. Ask's chunk too, when on.
      parseRoute(window.location.hash, BOOT_CTX).page === 'home' && import('../dashboard/components/home/MetricChart').catch(() => {}),
      // Owner decision 1: whether Ask is on for any of this person's sites leaves in this round too, and the Ask chunk
      // follows when it is (at once on a VITE_ASK build). Nothing waits for either: an answer here before the dashboard
      // paints lets Ask mount with the page (askSite.js askReadyNow), a later one mounts it after.
      import('../dashboard/internals/askSite').then((m) => m.askReady()).catch(() => {}),
      import('../dashboard/startup')
        .then((m) => {
          m.prefetchStartup(m.startupReads(window.location.hash, hint.ws));
          return m;
        })
        .catch(() => null))
    : null;
  return (session) => {
    if (!session && hint) {
      forgetBoot();
      startup.then((m) => m?.dropStartup());
      import('../dashboard/internals/askSite').then((m) => m.forgetAskOn()).catch(() => {});
    }
    return session;
  };
}
