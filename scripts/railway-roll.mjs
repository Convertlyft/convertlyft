#!/usr/bin/env node
/**
 * RAILWAY ROLL — deploy the windowed cron services only when no long job is running.
 *
 *   node scripts/railway-roll.mjs                    # plan: which services lag master, nothing sent
 *   node scripts/railway-roll.mjs --apply            # deploy master's SHA to each lagging windowed service
 *   node scripts/railway-roll.mjs --autodeploy=off --apply   # once: take the windowed services off auto-deploy
 *   node scripts/railway-roll.mjs --fleet --sha=<40 hex> [--image=<ref>] [--apply]   # CVL-770: after each deploy-prod,
 *        EVERY job service not at the sha, held while it runs or is due; <ref> is that run's digest-pinned image
 *        (its `jobs-image` artifact), required while RAILWAY_IMAGE_DEPLOY names any service
 *
 * WHY. Railway redeploys every git-linked service on every master merge, and a redeploy kills a cron
 * that is mid-run. Measured 2026-10-12/13: rank-cron's paid batches for two customers were cut ("still
 * running 120 minutes after its claim") by merges between 02:00 and 05:00 UTC — a day of rank data each.
 *
 * WHAT IS WINDOWED. A service whose schedule fires at a fixed minute (daily, weekly, hourly) runs long
 * enough to be hurt; one on a `*\/N` minute step runs for seconds and simply runs again N minutes later.
 * Those kept auto-deploy until 3 Nov 2026 (CVL-770): every merge then queued their builds ahead of
 * ask-worker's, so their GitHub triggers were deleted, and every job service now moves with the fleet run
 * (--fleet) after each deploy-prod. The list comes from the job registry (packages/db/src/job-registry.mjs),
 * which a test already holds equal to the fleet. A `*\/N` job that someone took OFF auto-deploy (a mailer,
 * an eraser) is rolled too, read live from Railway, unless it is HELD (HELD_SERVICES below).
 *
 * WHEN. Run by hand at 10:00, 16:00 or 20:00 UTC (the railway-roll.yml workflow, disabled since, was removed in CVL-970), all
 * clear of every windowed job's run (the long ones fire between 20:15 and 07:30). It also refuses to
 * deploy outside ROLL_HOURS unless --force, so a manual run cannot reopen the hole.
 *
 * Token: RAILWAY_TOKEN (a project token, header Project-Access-Token) or RAILWAY_API_TOKEN (account,
 * Bearer). Prints no secret. Measured 2026-10-13: a project token can deploy (the workflow's job) but
 * Railway answers "Bad Access" to the auto-deploy switch, so --autodeploy needs the account token and
 * RAILWAY_PROJECT_ID / RAILWAY_ENVIRONMENT_ID. Done once that day for every windowed service.
 */
import { spawnSync } from 'node:child_process';
import { argv, env, exit } from 'node:process';
import { pathToFileURL } from 'node:url';
import { JOB_REGISTRY } from '../packages/db/src/job-registry.mjs';
// CVL-644: the always-on workers (ask-worker) deploy only with deploy-prod, pinned to its sha (railway-workers.mjs).
import { DEPLOY_PROD_ONLY } from './railway-workers.mjs';
// CVL-770: one image for the job services (railway-image.mjs), and the hold rules the fleet run deploys by.
import { deployAt, deployedShaOf, imageVerified, imageWanted, parseRef } from './railway-image.mjs';
import { deployWhenFree } from './railway-hold.mjs';

const API = 'https://backboard.railway.com/graphql/v2';
/** UTC hours a deploy may happen in (inclusive start, exclusive end). */
export const ROLL_HOURS = [8, 21];

/** The Railway services whose schedule fires at a fixed minute: deployed by this script, not on merge. */
export function windowedServices(registry = JOB_REGISTRY) {
  return registry
    .filter((e) => e.host === 'railway' && !/^\*\/\d+$/.test(String(e.cadence).split(/\s+/)[0]))
    .map((e) => e.service);
}

/**
 * Railway services that exist but are not run there: never deployed on a merge and never rolled.
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * onto Railway is a later decision; until then it only has to stay off auto-deploy.
 */
export const PARKED_SERVICES = ['mautic-sync'];

/**
 * Off auto-deploy and NOT rolled, until a person takes the name out of this list. Empty since 2026-10-20 17:2xZ:
 * watch-sweep and lifecycle-email were held while #1117's notices had no kill switch; CVL_NOTICES_SEND (#1185)
 * is live and the owner approved sending, so the roll keeps them current again (auto-deploy stays OFF).
 */
export const HELD_SERVICES = [];

/** Every Railway job in the registry: the services this script may roll at all (never the app services). */
const registryServices = (registry = JOB_REGISTRY) => registry.filter((e) => e.host === 'railway').map((e) => e.service);

export const inRollHours = (now = new Date()) => now.getUTCHours() >= ROLL_HOURS[0] && now.getUTCHours() < ROLL_HOURS[1];

/**
 * CVL-502 review: where a service's deployed commit stands against `sha`, from this checkout's history (the workflow
 * fetches it whole). 'ahead': it already runs a descendant (an auto-deploy job moved past a red HEAD's newest green);
 * 'behind': `sha` is newer, or nothing is deployed; 'unknown': not in this history (a branch build, a missing fetch).
 */
export function gitRelation(sha, commit, cwd = undefined) {
  if (!commit) return 'behind';
  const ancestor = (a, b) => spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd }).status === 0;
  if (ancestor(sha, commit)) return 'ahead';
  return ancestor(commit, sha) ? 'behind' : 'unknown';
}

/** Which windowed services to deploy: present on Railway, and behind `sha` (never rolled backward). */
export function rollPlan(services, windowed, sha, relation = () => 'behind') {
  return services
    .filter((s) => windowed.includes(s.name))
    .map((s) => {
      const where = s.commit === sha ? 'same' : relation(sha, s.commit);
      return { ...s, where, stale: where === 'behind' };
    });
}

function client() {
  const headers = { 'content-type': 'application/json' };
  if (env.RAILWAY_API_TOKEN) headers.authorization = `Bearer ${env.RAILWAY_API_TOKEN}`;
  else if (env.RAILWAY_TOKEN) headers['Project-Access-Token'] = env.RAILWAY_TOKEN;
  else throw new Error('RAILWAY_TOKEN (project) or RAILWAY_API_TOKEN (account) is required');
  return async (query, variables = {}) => {
    const r = await fetch(API, { method: 'POST', headers, body: JSON.stringify({ query, variables }) });
    const j = await r.json();
    if (j.errors) throw new Error(JSON.stringify(j.errors).slice(0, 300));
    return j.data;
  };
}

export async function main(args = argv.slice(2), deps = {}) {
  const gql = deps.gql ?? client();
  const now = deps.now ?? new Date();
  const apply = args.includes('--apply');
  const force = args.includes('--force');
  const auto = args.find((a) => a.startsWith('--autodeploy='))?.split('=')[1];
  const sha = (args.find((a) => a.startsWith('--sha='))?.split('=')[1] ?? env.GITHUB_SHA ?? '').trim();

  let projectId = env.RAILWAY_PROJECT_ID;
  let environmentId = env.RAILWAY_ENVIRONMENT_ID;
  if (!projectId || !environmentId) {
    const t = await gql('{ projectToken { projectId environmentId } }').catch(() => null);
    projectId ||= t?.projectToken?.projectId;
    environmentId ||= t?.projectToken?.environmentId;
  }
  if (!projectId || !environmentId) throw new Error('could not resolve the Railway project and environment');

  const d = await gql(`query($id:String!){project(id:$id){services{edges{node{id name serviceInstances{edges{node{environmentId source{image}}}} deployments(first:1){edges{node{id status meta}}}}}}}}`, { id: projectId });
  const services = d.project.services.edges.map(({ node }) => ({
    id: node.id,
    name: node.name,
    // CVL-770: an image deployment has no commitHash; its sha is the image tag.
    commit: deployedShaOf(node.deployments.edges[0]?.node.meta),
    deployed: node.deployments.edges.length > 0,
    image: Boolean(node.serviceInstances?.edges?.find((e) => e.node.environmentId === environmentId)?.node.source?.image),
  }));
  // CR #3 (CVL-644): the registry is injectable so a test can list a deploy-prod-only service and see it skipped.
  const registry = deps.registry ?? JOB_REGISTRY;
  const windowed = windowedServices(registry);

  if (auto === 'on' || auto === 'off') {
    const targets = services.filter((s) => windowed.includes(s.name) || PARKED_SERVICES.includes(s.name));
    for (const s of targets) {
      console.log(`  ${s.name.padEnd(22)} auto-deploy ${auto}${apply ? '' : '  (plan)'}`);
      if (apply) {
        const r = await gql('mutation($i:ServiceInstanceAutoDeployUpdateInput!){serviceInstanceAutoDeployUpdate(input:$i){enabled}}', {
          i: { serviceId: s.id, environmentId, projectId, enabled: auto === 'on' },
        });
        if (r?.serviceInstanceAutoDeployUpdate?.enabled !== (auto === 'on')) throw new Error(`${s.name}: Railway did not confirm auto-deploy ${auto}`);
      }
    }
    return 0;
  }

  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('--sha=<40 hex> (or GITHUB_SHA) is required to roll');
  if (args.includes('--fleet')) {
    const imageRef = args.find((a) => a.startsWith('--image='))?.slice('--image='.length) || null;
    return fleet({ gql, services, sha, imageRef, projectId, environmentId, apply, deps });
  }
  // 2026-10-20: a */N job taken off auto-deploy (a mailer, an eraser) gets no build from a merge, so it is
  // rolled here too. Railway's own answer decides: no deployment trigger = off auto-deploy.
  const offAuto = [];
  for (const s of services.filter((x) => registryServices(registry).includes(x.name) && !windowed.includes(x.name))) {
    const t = await gql('query($p:String!,$e:String!,$s:String!){deploymentTriggers(projectId:$p,environmentId:$e,serviceId:$s){edges{node{id}}}}', {
      p: projectId, e: environmentId, s: s.id,
    });
    if ((t?.deploymentTriggers?.edges ?? []).length === 0) offAuto.push(s.name);
  }
  const held = deps.held ?? HELD_SERVICES;
  // CVL-770: a service on the image moves only with the fleet run, which deploys the image deploy-prod built; the roll's
  // sha (the newest green) has no image unless deploy-prod shipped it.
  const onImage = services.filter((s) => s.image).map((s) => s.name);
  if (onImage.length) console.log(`  on the image, moved by the fleet run only: ${onImage.join(', ')}`);
  const rolled = [...windowed, ...offAuto].filter((n) => !held.includes(n) && !PARKED_SERVICES.includes(n) && !DEPLOY_PROD_ONLY.includes(n) && !onImage.includes(n));
  const plan = rollPlan(services, rolled, sha, deps.relation ?? gitRelation);
  const stale = plan.filter((p) => p.stale);
  const said = { same: 'on master', ahead: 'ahead of green, kept', unknown: 'commit not in master history, skipped' };
  for (const p of plan) console.log(`  ${p.name.padEnd(22)} ${p.stale ? `${(p.commit ?? 'none').slice(0, 8)} -> ${sha.slice(0, 8)}` : said[p.where]}`);
  for (const p of plan.filter((x) => x.where === 'unknown')) {
    console.warn(`::warning::railway-roll: ${p.name} runs ${String(p.commit).slice(0, 8)}, not in master history: not rolled`);
  }
  if (stale.length === 0) {
    console.log('railway-roll: no windowed service is behind the green commit.');
    return 0;
  }
  if (!apply) {
    console.log(`railway-roll: ${stale.length} to deploy. PLAN ONLY — re-run with --apply.`);
    return 0;
  }
  if (!inRollHours(now) && !force) {
    console.error(`railway-roll: ${now.toISOString()} is outside ${ROLL_HOURS[0]}:00–${ROLL_HOURS[1]}:00 UTC, when long jobs run. Refusing (--force to override).`);
    return 2;
  }
  for (const p of stale) {
    await gql('mutation($s:String!,$e:String!,$c:String!){serviceInstanceDeployV2(serviceId:$s,environmentId:$e,commitSha:$c)}', {
      s: p.id, e: environmentId, c: sha,
    });
    console.log(`  deployed ${p.name}`);
  }
  return 0;
}

/** Services the fleet run never deploys: the app services (@convertlyft/*), parked ones, and deploy-prod's own. */
export const fleetSkipped = (name) => /^@convertlyft\//.test(name) || PARKED_SERVICES.includes(name) || DEPLOY_PROD_ONLY.includes(name);

/**
 * CVL-770: THE FLEET RUN, in the repo (it was the Orchestrator's railway-fleet-redeploy.sh). After each deploy-prod, every
 * job service whose deployment is not at `sha` (nor ahead of it) is deployed at it: on the image or from the repo, as
 * RAILWAY_IMAGE_DEPLOY says (railway-image.mjs deployAt), each held while it runs or is due (railway-hold.mjs). Before
 * any image deploy, `imageRef` must be this sha pinned by digest, in the registry, labelled with this sha
 * (imageVerified): a build that failed or a foreign image deploys nothing. Then it waits for each deployment
 * (40 x 30 s), and an image deployment counts only when Railway ran exactly that digest; one line, as the shell did.
 */
async function fleet({ gql, services, sha, imageRef, projectId, environmentId, apply, deps }) {
  const relation = deps.relation ?? gitRelation;
  const log = deps.log ?? ((line) => console.log(line));
  const plan = services.filter((s) => s.deployed && !fleetSkipped(s.name)).map((s) => ({ ...s, where: s.commit === sha ? 'same' : relation(sha, s.commit) }));
  const stale = plan.filter((p) => p.where !== 'same' && p.where !== 'ahead');
  for (const p of stale) log(`  ${p.name.padEnd(26)} ${(p.commit ?? 'none').slice(0, 8)} -> ${sha.slice(0, 8)} ${imageWanted(p.name) ? 'image' : 'repo'}`);
  if (stale.length === 0) { log(`fleet already at ${sha.slice(0, 9)}`); return 0; }
  if (!apply) { log(`railway-roll --fleet: ${stale.length} to deploy. PLAN ONLY — re-run with --apply.`); return 0; }
  const wanted = stale.some((p) => imageWanted(p.name));
  if (wanted) {
    if (parseRef(imageRef)?.sha !== sha) {
      log(`railway-roll --fleet: --image must be ${sha.slice(0, 8)} pinned by digest (deploy-prod's jobs-image artifact); nothing deployed`);
      return 1;
    }
    const verified = await (deps.imageVerified ?? imageVerified)(imageRef).catch((e) => { log(`railway-roll --fleet: ${String(e.message ?? e).slice(0, 200)}; nothing deployed`); return false; });
    if (!verified) return 1;
  }
  const deploy = (s) => deployAt({ gql, projectId, environmentId, service: s, sha, imageRef: imageWanted(s.name) ? imageRef : null, credentials: deps.credentials });
  const digest = parseRef(imageRef)?.digest;
  const { deployed } = await deployWhenFree(stale, { gql, deploy, environment: environmentId, project: projectId, waitMin: Number(env.FLEET_WAIT_MIN ?? 25), ...(deps.hold ?? {}) });
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let pend = 0;
  let bad = [];
  for (let round = 0; round < 40; round++) {
    pend = 0;
    bad = [];
    for (const x of deployed) {
      const d = x.dep === 'ERR' ? null : (await gql('query($id:String!){deployment(id:$id){status meta}}', { id: x.dep }).catch(() => null))?.deployment;
      const image = imageWanted(x.name);
      const st = !d ? 'ERR' : d.status === 'SUCCESS' && image && d.meta?.imageDigest !== digest ? 'DIGEST' : d.status;
      if (/^(FAILED|CRASHED|REMOVED|ERR|DIGEST)$/.test(st)) bad.push(`${x.name}=${st}`);
      else if (st !== 'SUCCESS') pend += 1;
    }
    if (pend === 0) break;
    await sleep(30_000);
  }
  log(`${new Date().toISOString().slice(11, 16)}Z fleet ${sha.slice(0, 9)}: ${deployed.length} deployed, pending=${pend}, bad=[${bad.join(' ')}]`);
  return 0;
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  main().then((code) => { process.exitCode = code; }, (error) => { console.error(`railway-roll: ${error.message}`); exit(1); });
}
