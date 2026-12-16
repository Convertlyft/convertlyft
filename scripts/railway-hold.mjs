/**
 * [removed when published: a note that named a real site or a private business detail]
 * deploy each Railway service only when the deploy cannot kill a run. A deploy that goes live while a cron runs kills the
 * run and no job_runs marker is written (replay-pack 10-30 15:25 and 18:25, the fleet redeploys at 15:25:55 and 18:28:55).
 * So a service is HELD while its instance is RUNNING (Railway's deployment.instances, seen live 10-31 04:20) and, on a
 * fixed-minute schedule, while it fires within LEAD_MIN (it would start during the deploy). A *\/N step job only waits out
 * its run: it runs again N minutes later anyway (railway-roll.mjs's rule). A service with no cron schedule is never held.
 * Held ones are checked every 30 s and deployed as each frees up; any still held after `waitMin` is skipped and named,
 * and the next fleet run picks it up (it deploys whatever lags the sha). The deploy itself is the caller's (`deploy`):
 * an image or a commit, scripts/railway-image.mjs.
 */
export const LEAD_MIN = 10;
// 3 Nov (route-timing 11-03, Bugs Finisher; the Orchestrator's copy fixed the same day): Railway reports a cron's instance
// RUNNING a minute or more after its minute, so a fixed-minute job is also held for LAG_MIN after it fired, until
// 'running' can see it.
export const LAG_MIN = 5;
const RUNNING = new Set(['RUNNING', 'INITIALIZING', 'RESTARTING']); // DeploymentInstanceStatus values of a live run

const part = (p, v) => {
  const step = /^\*\/(\d+)$/.exec(p);
  if (step) return v % Number(step[1]) === 0;
  const range = /^(\d+)-(\d+)$/.exec(p);
  if (range) return v >= Number(range[1]) && v <= Number(range[2]);
  return Number(p) === v;
};
const field = (f, v) => f === '*' || f.split(',').some((p) => part(p, v));

/** Does a five-field cron (UTC) fire at this minute? ponytail: no names (MON, JAN) and no dom/dow OR rule: none in use. */
export function cronMatches(expr, d) {
  const [m, h, dom, mon, dow] = expr.trim().split(/\s+/);
  const day = d.getUTCDay();
  return field(m, d.getUTCMinutes()) && field(h, d.getUTCHours()) && field(dom, d.getUTCDate())
    && field(mon, d.getUTCMonth() + 1) && (field(dow, day) || (day === 0 && field(dow, 7)));
}

/** Does it fire in [now - back, now + minutes]? The minute now is in counts: a run may be starting. */
export function firesWithin(expr, now, minutes, back = 0) {
  const first = Math.floor((now.getTime() - back * 60_000) / 60_000) * 60_000;
  for (let t = first; t <= now.getTime() + minutes * 60_000; t += 60_000) if (cronMatches(expr, new Date(t))) return true;
  return false;
}

/** Why a service may not be deployed now: 'running', 'due', or null. */
export function holdOf({ status, cron }, now, lead = LEAD_MIN) {
  if (!cron) return null;
  if (RUNNING.has(status)) return 'running';
  if (!/^\*\/\d+$/.test(cron.trim().split(/\s+/)[0]) && firesWithin(cron, now, lead, LAG_MIN)) return 'due';
  return null;
}

const STATES = `query($p:String!){project(id:$p){services{edges{node{id
  serviceInstances{edges{node{environmentId cronSchedule}}} deployments(first:1){edges{node{instances{status}}}}}}}}}`;

/** serviceId → { status, cron } in this environment, from one read of the project. */
export async function readStates(gql, project, environment) {
  const data = await gql(STATES, { p: project });
  return new Map(data.project.services.edges.map(({ node: n }) => [n.id, {
    status: n.deployments.edges[0]?.node.instances?.[0]?.status ?? null,
    cron: n.serviceInstances.edges.find((e) => e.node.environmentId === environment)?.node.cronSchedule ?? null,
  }]));
}

/**
 * Deploy each of `services` ({ name, id, ... }) with `deploy(service)` once nothing holds it. Returns what was deployed
 * ({ name, dep }, dep 'ERR' when the deploy threw, with the reason logged) and what was skipped.
 */
export async function deployWhenFree(services, { gql, deploy, environment, project, now = () => new Date(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), waitMin = 25, lead = LEAD_MIN, log = (s) => console.error(s) }) {
  const deployed = [];
  const said = new Set();
  const until = now().getTime() + waitMin * 60_000;
  let left = services;
  for (;;) {
    let states = null;
    try { states = await readStates(gql, project, environment); } catch (e) { log(`railway-hold: could not read the fleet (${String(e.message ?? e).slice(0, 120)}); waiting`); }
    const waiting = [];
    for (const s of left) {
      const hold = states ? holdOf(states.get(s.id) ?? {}, now(), lead) : 'unread';
      if (hold) {
        if (!said.has(`${s.id}:${hold}`)) log(`railway-hold: ${s.name} held (${hold}), waiting up to ${waitMin} min`);
        said.add(`${s.id}:${hold}`);
        waiting.push({ ...s, hold });
        continue;
      }
      const dep = await deploy(s).catch((e) => { log(`railway-hold: ${s.name} deploy failed: ${String(e.message ?? e).slice(0, 200)}`); return 'ERR'; });
      deployed.push({ name: s.name, dep: dep ?? 'ERR' });
      await sleep(2_000);
    }
    left = waiting;
    if (left.length === 0 || now().getTime() >= until) break;
    await sleep(30_000);
  }
  if (left.length) log(`railway-hold: skipped ${left.map((s) => `${s.name}=${s.hold}`).join(' ')} after ${waitMin} min; the next fleet run deploys them`);
  return { deployed, skipped: left };
}
