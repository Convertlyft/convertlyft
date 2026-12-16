#!/usr/bin/env node
/**
 * THE ALWAYS-ON RAILWAY SERVICES, AND THE ONE WAY THEY DEPLOY (CVL-644, Ask S1; ADR 0002, owner G9).
 *
 *   node scripts/railway-workers.mjs deploy --sha=<40 hex>    # deploy-prod's step: each worker at that sha
 *   node scripts/railway-workers.mjs rollback --to=<deployment id> --sha=<40 hex> --head=<40 hex> [--dry-run]
 *                                                             # deploy-prod, after the web deploy (CVL-770)
 *   node scripts/railway-workers.mjs wait --sha=<40 hex>      # deploy-prod, before the web goes live (CVL-770 4 iv b)
 *
 * `ask-worker` runs Ask's steps (packages/db/src/ask-worker.ts). Unlike the cron FLEET it never finishes, so a merge
 * that redeploys it kills a step mid-way, and a worker on a different commit from the web runs different tool code.
 * So it deploys ONLY here, from deploy-prod, at the sha that run just shipped to Vercel — never on a merge (its
 * auto-deploy is off: railway-fleet sets it and reads it back, and this refuses a service where it is on), never by
 * railway-roll (DEPLOY_PROD_ONLY), never by railway-fleet's --apply (it configures, it does not deploy).
 *
 * CREATING THE SERVICE IS A PRODUCTION DEPLOY and needs the owner's OK: `railway-fleet.mjs --apply --only=ask-worker`.
 * Until it exists this step says so and deploys nothing.
 *
 * Importable: no side effects at module scope (railway-fleet.mjs authenticates at import; this does not).
 * Token: RAILWAY_TOKEN (project, Project-Access-Token) or RAILWAY_API_TOKEN (account, Bearer). Prints no secret.
 */
import { appendFileSync } from 'node:fs';
import { argv, env } from 'node:process';
import { pathToFileURL } from 'node:url';
import { live as liveWeb } from './deploy-guard.mjs';
// CVL-770: the worker runs the one jobs image when RAILWAY_IMAGE_DEPLOY names it (or is 'on'); its deployments then
// carry the image tag, not a commitHash, so every "which sha is this deployment" reads deployedShaOf.
import { deployAt, deployedShaOf, imageWanted, parseRef, restoreSource } from './railway-image.mjs';

const API = 'https://backboard.railway.com/graphql/v2';

export const ASK_WORKER = Object.freeze({
  name: 'ask-worker',
  // CVL-825: vite-node itself (a dependency, its bin is in the image), on the npm script's own command. Through npm, a
  // deploy's SIGTERM reached npm's `sh -c`, which died without passing it on: the worker never stopped claiming and was
  // removed mid-step with no "stopping" line.
  start: 'node_modules/.bin/vite-node scripts/ask-worker.ts',
  // CVL-825: after SIGTERM Railway keeps the replaced worker this long (null: ~155 ms), so the step in hand can finish
  // inside its lease (LEASE_SECONDS, ask-runner.ts).
  drainingSeconds: 300,
  // Review of #2323 (Ask Lead): the old worker keeps running this long after the new one is up, without SIGTERM, so it
  // claims until the web flips (its own release gate stops it within the S2 minute) and Ask has no gap at all.
  overlapSeconds: 60,
  // The worker reads nothing else (packages/db/src/ask-worker.ts ASK_WORKER_ENV.required). It connects as its own role,
  // cvl_ask_worker (migration 0529), and exits 2 without the URL or on any other login. ASK_MCP_URL (CVL-648) is the
  // MCP door's https origin, where each step calls its tools on its own credential; not a secret.
  // S2 (CVL-645): ASK_WEB_URL and HEALTH_CHECK_TOKEN let it read the web's release (it claims only while it runs the
  // web's build); CONVERTLYFT_DEPLOYED_SHA comes from railway-fleet (RAILWAY_GIT_COMMIT_SHA).
  // OPENROUTER_API_KEY (CVL-646): the real loop's model calls; without it the entry refuses to start (R3-27), so a
  // service created without it would only restart forever.
  vars: Object.freeze(['DATABASE_URL', 'ASK_MCP_URL', 'ASK_WEB_URL', 'HEALTH_CHECK_TOKEN', 'OPENROUTER_API_KEY']),
  // Where railway-fleet reads each value on the machine that runs it: the cvl_ask_worker pooler URL, under its own
  // name. Never that machine's DATABASE_URL, which is cvl_cron's (the login every other job shares).
  varSources: Object.freeze({ DATABASE_URL: 'ASK_WORKER_DATABASE_URL' }),
  // A worker that exits (a refused start, a lost database) is started again; a cron's NEVER would leave Ask dead.
  restartPolicyType: 'ON_FAILURE',
});

export const WORKER_SERVICES = Object.freeze([ASK_WORKER]);

/** Services only deploy-prod deploys: railway-roll skips them whatever their state. */
export const DEPLOY_PROD_ONLY = Object.freeze(WORKER_SERVICES.map((w) => w.name));

function client() {
  const headers = { 'content-type': 'application/json', 'user-agent': 'convertlyft-workers/1.0' };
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

/**
 * Deploy every worker service at `sha`. Returns one { name, result } per worker: 'deployed', or 'absent' (not
 * created yet). Throws, deploying nothing more, on a bad sha or a worker still on auto-deploy.
 */
export async function deployWorkers({ gql, sha, imageRef = null, log = (line) => console.log(line) }) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error('a full 40-hex sha is required (--sha=<sha>)');
  let projectId = env.RAILWAY_PROJECT_ID;
  let environmentId = env.RAILWAY_ENVIRONMENT_ID;
  if (!projectId || !environmentId) {
    const t = await gql('{ projectToken { projectId environmentId } }').catch(() => null);
    projectId ||= t?.projectToken?.projectId;
    environmentId ||= t?.projectToken?.environmentId;
  }
  if (!projectId || !environmentId) throw new Error('could not resolve the Railway project and environment');
  const d = await gql('query($id:String!){project(id:$id){services{edges{node{id name}}}}}', { id: projectId });
  const ids = new Map(d.project.services.edges.map(({ node }) => [node.name, node.id]));
  const out = [];
  for (const worker of WORKER_SERVICES) {
    const id = ids.get(worker.name);
    if (!id) {
      log(`railway-workers: ${worker.name} is not created yet (railway-fleet --apply --only=${worker.name}, owner's OK); nothing deployed`);
      out.push({ name: worker.name, result: 'absent' });
      continue;
    }
    // Railway's own answer: a service with a deployment trigger is on auto-deploy, and a merge would redeploy it.
    const t = await gql('query($p:String!,$e:String!,$s:String!){deploymentTriggers(projectId:$p,environmentId:$e,serviceId:$s){edges{node{id}}}}', {
      p: projectId, e: environmentId, s: id,
    });
    if ((t?.deploymentTriggers?.edges ?? []).length > 0) {
      throw new Error(`${worker.name} is on auto-deploy: a merge would redeploy it at another sha. Turn it off (railway-fleet --apply --only=${worker.name}); nothing deployed`);
    }
    // THE WORKER'S OWN RELEASE, AS A LITERAL (S2's gate compares it with the web's releaseId). A Railway reference,
    // ${{RAILWAY_GIT_COMMIT_SHA}}, renders EMPTY on an API deploy of a service with no GitHub trigger: on 11-02 the worker
    // restart-looped "CONVERTLYFT_DEPLOYED_SHA (the 40-hex commit) not set". So the exact sha is written here, no
    // deploy of its own (the one below picks it up), and read back unrendered before anything is deployed.
    await gql('mutation($i:VariableCollectionUpsertInput!){variableCollectionUpsert(input:$i)}', {
      i: { projectId, environmentId, serviceId: id, variables: { CONVERTLYFT_DEPLOYED_SHA: sha }, skipDeploys: true },
    });
    const back = await gql('query($p:String!,$e:String!,$s:String!){variables(projectId:$p,environmentId:$e,serviceId:$s,unrendered:true)}', {
      p: projectId, e: environmentId, s: id,
    });
    if (back?.variables?.CONVERTLYFT_DEPLOYED_SHA !== sha) {
      throw new Error(`${worker.name}: CONVERTLYFT_DEPLOYED_SHA did not read back as ${sha.slice(0, 8)}; nothing deployed`);
    }
    // CVL-770 (a1): deploy-prod now starts the worker BEFORE the web, so it remembers what was live: if the web then
    // fails to ship, `rollback` puts exactly that deployment back.
    const previous = await liveDeployment(gql, id, environmentId);
    // CVL-770: the image this run pushed, pinned by digest (a pull, no build), when the switch names the worker; else the
    // repo build at the commit as before (deploy-prod passes no image when its image job pushed none).
    // ownSha: the literal above is the worker's own; going back to the repo must not reset it to a reference.
    const image = imageWanted(worker.name) ? imageRef : null;
    if (imageWanted(worker.name) && !imageRef) log(`railway-workers: ${worker.name} is switched to the image, but this run pushed none; building from the repo`);
    // #2146 review (Ask Lead 5): a deploy that fails after the pin above (the login, a source that does not read back)
    // would leave the worker labelled with this sha over the old code until something redeploys it. Put the pin and
    // the source back to what is live, then fail as before.
    const dep = await deployAt({ gql, projectId, environmentId, service: { id, name: worker.name }, sha, imageRef: image, ownSha: true }).catch(async (error) => {
      // Only onto a real sha (Ask Lead ii): an empty pin is the 11-02 restart loop. Unknown: left as it is, and said.
      if (previous && /^[0-9a-f]{40}$/.test(previous.sha)) await undoPin(gql, { projectId, environmentId, serviceId: id, previous, log }).catch((e) => log(`railway-workers: could not put ${worker.name} back (${String(e.message ?? e).slice(0, 120)})`));
      else log(`railway-workers: ${worker.name}'s live deployment carries no sha; its pin and source are left as they are`);
      throw error;
    });
    log(`railway-workers: ${worker.name} deploying ${sha.slice(0, 8)}${image ? ' (the image)' : ''} (deployment ${dep ?? 'unknown'}; was ${previous ? `${previous.sha.slice(0, 8)}, deployment ${previous.id}` : 'none live'})`);
    out.push({ name: worker.name, result: 'deployed', ...(previous ? { previous } : {}) });
  }
  return out;
}

/** After a failed deploy: the worker's pin and source back to its live deployment (`previous`), read back. */
async function undoPin(gql, { projectId, environmentId, serviceId, previous, log }) {
  await gql('mutation($i:VariableCollectionUpsertInput!){variableCollectionUpsert(input:$i)}', {
    i: { projectId, environmentId, serviceId, variables: { CONVERTLYFT_DEPLOYED_SHA: previous.sha }, skipDeploys: true },
  });
  const live = ((await gql('query($s:String!,$e:String!){deployments(first:10,input:{serviceId:$s,environmentId:$e}){edges{node{id status createdAt meta}}}}', { s: serviceId, e: environmentId }))
    ?.deployments?.edges ?? []).map((x) => x.node).find((n) => n.id === previous.id);
  if (live) await restoreSource({ gql, environmentId, service: { id: serviceId, name: ASK_WORKER.name }, meta: live.meta });
  log(`railway-workers: ${ASK_WORKER.name} put back on ${previous.sha.slice(0, 8)} (pin${live ? ' and source' : ''}) after the failed deploy`);
}

/** The service's live deployment (its newest SUCCESS), as { id, sha }, or null. */
async function liveDeployment(gql, serviceId, environmentId) {
  const d = await gql('query($s:String!,$e:String!){deployments(first:10,input:{serviceId:$s,environmentId:$e}){edges{node{id status createdAt meta}}}}', {
    s: serviceId, e: environmentId,
  });
  const live = (d?.deployments?.edges ?? []).map((x) => x.node).find((n) => n.status === 'SUCCESS');
  return live ? { id: live.id, sha: deployedShaOf(live.meta) ?? '' } : null;
}

/**
 * CVL-770 (a1): THE WEB DID NOT SHIP, SO THE WORKER GOES BACK. deploy-prod starts ask-worker before the web, then runs
 * this after the web deploy whatever happened to it (failed, guard-rolled-back, cancelled). It never infers from step
 * outcomes (Orch review #2129: a cancel may come after Vercel promoted): it reads the sha the web SERVES now. The web
 * serves this run's sha (`head`): the worker stays, and nothing changes. Anything else: a worker left on the new sha would
 * never claim (S2's gate wants the web's sha), so:
 *   1. pin CONVERTLYFT_DEPLOYED_SHA to the previous sha again, and read it back;
 *   2. cancel any worker deployment still in flight at another sha, so the new build can never go live later;
 *   3. if the deployment that was live before (`to`, remembered by `deploy`) is still the live one, that is all;
 *      otherwise roll back to it, and read back a SUCCESS at the previous sha.
 * Railway refusing, a rollback deployment that fails, or no SUCCESS in time throws, so the job fails loudly.
 * `dryRun` says what it would do and calls nothing that changes Railway.
 */
const IN_FLIGHT = /QUEUED|WAITING|INITIALIZING|BUILDING|DEPLOYING/;
export async function rollbackWorkers({ gql, to, sha, head, served = async () => (await liveWeb('convertlyft.example')).sha, log = (line) => console.log(line), dryRun = false, waitMs = 600_000, pollMs = 10_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() }) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error('rollback needs the previous full 40-hex sha (--sha=<sha>)');
  if (!/^[0-9a-f]{40}$/.test(head ?? '')) throw new Error("rollback needs this run's full 40-hex sha (--head=<sha>)");
  if (!to) throw new Error('rollback needs the deployment to put back (--to=<deployment id>)');
  // What the web serves NOW decides. Unreadable: change nothing and fail loudly (a guess either way could strand Ask).
  const web = await served().catch((error) => { throw new Error(`could not read the sha the web serves (${String(error?.message ?? error).slice(0, 120)}); the worker was left as it is`); });
  if (!/^[0-9a-f]{40}$/.test(web ?? '')) throw new Error(`the web's live deployment carries no sha (${web ?? 'none'}); the worker was left as it is`);
  if (web === head) {
    log(`railway-workers: the web shipped ${head.slice(0, 8)}; ${ASK_WORKER.name} stays on it`);
    return { name: ASK_WORKER.name, result: 'web-shipped' };
  }
  const t = await gql('{ projectToken { projectId environmentId } }').catch(() => null);
  const projectId = env.RAILWAY_PROJECT_ID || t?.projectToken?.projectId;
  const environmentId = env.RAILWAY_ENVIRONMENT_ID || t?.projectToken?.environmentId;
  if (!projectId || !environmentId) throw new Error('could not resolve the Railway project and environment');
  const d = await gql('query($id:String!){project(id:$id){services{edges{node{id name}}}}}', { id: projectId });
  const serviceId = new Map(d.project.services.edges.map(({ node }) => [node.name, node.id])).get(ASK_WORKER.name);
  if (!serviceId) throw new Error(`${ASK_WORKER.name} does not exist; nothing to roll back`);
  const list = async () => ((await gql('query($s:String!,$e:String!){deployments(first:10,input:{serviceId:$s,environmentId:$e}){edges{node{id status createdAt meta}}}}', { s: serviceId, e: environmentId }))
    ?.deployments?.edges ?? []).map((x) => x.node);
  const inFlight = (await list()).filter((n) => IN_FLIGHT.test(n.status) && deployedShaOf(n.meta) !== sha);
  if (dryRun) {
    log(`railway-workers: DRY RUN: the web serves ${web.slice(0, 8)}, not ${head.slice(0, 8)}: would pin CONVERTLYFT_DEPLOYED_SHA=${sha.slice(0, 8)}, cancel ${inFlight.length} in-flight deployment(s) [${inFlight.map((n) => n.id).join(', ')}], and roll ${ASK_WORKER.name} back to deployment ${to} unless it is still live; nothing changed`);
    return { name: ASK_WORKER.name, result: 'dry-run' };
  }
  await gql('mutation($i:VariableCollectionUpsertInput!){variableCollectionUpsert(input:$i)}', {
    i: { projectId, environmentId, serviceId, variables: { CONVERTLYFT_DEPLOYED_SHA: sha }, skipDeploys: true },
  });
  const back = await gql('query($p:String!,$e:String!,$s:String!){variables(projectId:$p,environmentId:$e,serviceId:$s,unrendered:true)}', { p: projectId, e: environmentId, s: serviceId });
  if (back?.variables?.CONVERTLYFT_DEPLOYED_SHA !== sha) throw new Error(`${ASK_WORKER.name}: CONVERTLYFT_DEPLOYED_SHA did not read back as ${sha.slice(0, 8)}; not rolled back`);
  for (const n of inFlight) {
    await gql('mutation($id:String!){deploymentCancel(id:$id)}', { id: n.id });
    log(`railway-workers: cancelled ${ASK_WORKER.name} deployment ${n.id} (${String(deployedShaOf(n.meta) ?? '').slice(0, 8)}, ${n.status}): the web did not ship it`);
  }
  // CVL-770 (#2146 review): the source goes back to what `to` ran (the previous image, or the repo), so nothing later
  // redeploys the newer image this run set. Unreadable: the source is left, and said.
  const prior = (await list()).find((n) => n.id === to);
  if (prior) {
    const back = await restoreSource({ gql, environmentId, service: { id: serviceId, name: ASK_WORKER.name }, meta: prior.meta });
    if (!back.unchanged) log(`railway-workers: ${ASK_WORKER.name}'s source is back on ${back.image ? 'the previous image' : 'the repo'}`);
  } else log(`railway-workers: deployment ${to} is not among the last 10; ${ASK_WORKER.name}'s source is left as it is`);
  const live = await liveDeployment(gql, serviceId, environmentId);
  if (live?.id === to && live.sha === sha) {
    log(`railway-workers: ROLLED BACK ${ASK_WORKER.name}: deployment ${to} (${sha.slice(0, 8)}) is still the live one, and the new build was stopped before it went live`);
    return { name: ASK_WORKER.name, result: 'kept-live', deployment: to };
  }
  const started = now();
  const ok = await gql('mutation($id:String!){deploymentRollback(id:$id)}', { id: to });
  if (ok?.deploymentRollback === false) throw new Error(`Railway refused to roll ${ASK_WORKER.name} back to deployment ${to}`);
  for (;;) {
    const fresh = (await list()).filter((n) => Date.parse(n.createdAt) >= started - 5_000);
    const failed = fresh.find((n) => /FAILED|CRASHED/.test(n.status));
    if (failed) throw new Error(`${ASK_WORKER.name}: the rollback deployment ${failed.id} ${failed.status}`);
    const done = fresh.find((n) => n.status === 'SUCCESS' && deployedShaOf(n.meta) === sha);
    if (done) {
      log(`railway-workers: ROLLED BACK ${ASK_WORKER.name} to ${sha.slice(0, 8)} (deployment ${done.id}): the web did not ship this run's sha, so the worker serves the previous one again`);
      return { name: ASK_WORKER.name, result: 'rolled-back', deployment: done.id };
    }
    if (now() - started > waitMs) throw new Error(`${ASK_WORKER.name}: no SUCCESS at ${sha.slice(0, 8)} within ${Math.round(waitMs / 1000)} s of the rollback`);
    await sleep(pollMs);
  }
}

/**
 * CVL-770 (4 iv b): THE WEB WAITS FOR THE WORKER. On 3 Nov the web went live while Railway still built the worker, so the
 * old worker (another sha) claimed nothing: the owner's turn waited 1,009 s. deploy-prod now runs this between the staged
 * web build and its promote: it reads ask-worker's newest deployment at `sha` until it is live (SUCCESS), and never
 * changes Railway. A build that stops (FAILED, CRASHED, CANCELLED, REMOVED), or no SUCCESS within `waitMs`, throws, and
 * the step's continue-on-error lets the web go ahead as before. No worker service yet: nothing to wait for.
 */
/** CVL-825: how often `wait` reads the worker's deployment. The web is promoted right after, so this bounds Ask's gap. */
export const WAIT_POLL_MS = 5_000;

export async function waitWorkers({ gql, sha, imageRef = null, log = (line) => console.log(line), waitMs = 900_000, pollMs = WAIT_POLL_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() }) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error('a full 40-hex sha is required (--sha=<sha>)');
  const t = await gql('{ projectToken { projectId environmentId } }').catch(() => null);
  const projectId = env.RAILWAY_PROJECT_ID || t?.projectToken?.projectId;
  const environmentId = env.RAILWAY_ENVIRONMENT_ID || t?.projectToken?.environmentId;
  if (!projectId || !environmentId) throw new Error('could not resolve the Railway project and environment');
  const d = await gql('query($id:String!){project(id:$id){services{edges{node{id name}}}}}', { id: projectId });
  const serviceId = new Map(d.project.services.edges.map(({ node }) => [node.name, node.id])).get(ASK_WORKER.name);
  if (!serviceId) {
    log(`railway-workers: ${ASK_WORKER.name} is not created yet; nothing to wait for`);
    return { name: ASK_WORKER.name, result: 'absent' };
  }
  const started = now();
  for (;;) {
    const list = (await gql('query($s:String!,$e:String!){deployments(first:10,input:{serviceId:$s,environmentId:$e}){edges{node{id status createdAt meta}}}}', { s: serviceId, e: environmentId }))
      ?.deployments?.edges ?? [];
    // Railway lists newest first: the newest deployment at this sha is the one deploy-prod just started.
    const mine = list.map((x) => x.node).find((n) => deployedShaOf(n.meta) === sha);
    // CVL-770: an image deployment counts only when Railway ran the digest this run pushed.
    if (mine?.status === 'SUCCESS' && imageRef && mine.meta?.image && mine.meta.imageDigest !== parseRef(imageRef)?.digest) {
      throw new Error(`${ASK_WORKER.name} deployment ${mine.id} ran ${String(mine.meta.imageDigest).slice(0, 19)}, not this run's image; the web goes ahead without it`);
    }
    if (mine?.status === 'SUCCESS') {
      const waitedMs = now() - started;
      log(`railway-workers: ${ASK_WORKER.name} is live at ${sha.slice(0, 8)} (deployment ${mine.id}) after ${Math.round(waitedMs / 1000)} s; the web goes live next`);
      return { name: ASK_WORKER.name, result: 'ready', deployment: mine.id, waitedMs };
    }
    if (mine && /FAILED|CRASHED|CANCELLED|REMOVED/.test(mine.status)) throw new Error(`${ASK_WORKER.name} deployment ${mine.id} at ${sha.slice(0, 8)} is ${mine.status}; the web goes ahead without it`);
    if (now() - started >= waitMs) throw new Error(`${ASK_WORKER.name}: no SUCCESS at ${sha.slice(0, 8)} within ${Math.round(waitMs / 1000)} s (newest at this sha: ${mine ? `${mine.id} ${mine.status}` : 'none'}); the web goes ahead without it`);
    await sleep(pollMs);
  }
}

export async function main(args = argv.slice(2), deps = {}) {
  const sha = args.find((a) => a.startsWith('--sha='))?.slice('--sha='.length) ?? '';
  const to = args.find((a) => a.startsWith('--to='))?.slice('--to='.length) ?? '';
  const head = args.find((a) => a.startsWith('--head='))?.slice('--head='.length) ?? '';
  // CVL-770: the digest-pinned image deploy-prod's image job pushed (its output), or none.
  const imageRef = args.find((a) => a.startsWith('--image='))?.slice('--image='.length) || env.JOBS_IMAGE || null;
  const log = deps.log ?? ((line) => console.log(line));
  const usage = () => { log('usage: node scripts/railway-workers.mjs deploy --sha=<40 hex> | rollback --to=<deployment id> --sha=<40 hex> --head=<40 hex> [--dry-run] | wait --sha=<40 hex>'); return 2; };
  if (!/^[0-9a-f]{40}$/.test(sha)) return usage();
  if (args[0] === 'deploy') {
    const out = await deployWorkers({ gql: deps.gql ?? client(), sha, imageRef, log });
    // deploy-prod reads what was live from here (CVL-770): the rollback step's --to and --sha.
    const prev = out.find((o) => o.name === ASK_WORKER.name)?.previous;
    const file = deps.githubOutput ?? env.GITHUB_OUTPUT;
    if (file && prev?.id && /^[0-9a-f]{40}$/.test(prev.sha)) (deps.append ?? appendFileSync)(file, `prev_id=${prev.id}\nprev_sha=${prev.sha}\n`);
    return 0;
  }
  if (args[0] === 'wait') {
    await waitWorkers({ gql: deps.gql ?? client(), sha, imageRef, log, ...(deps.wait ?? {}) });
    return 0;
  }
  if (args[0] === 'rollback' && to && /^[0-9a-f]{40}$/.test(head)) {
    await rollbackWorkers({ gql: deps.gql ?? client(), to, sha, head, log, dryRun: args.includes('--dry-run'), ...(deps.rollback ?? {}) });
    return 0;
  }
  return usage();
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  main().then((code) => { process.exitCode = code; }, (error) => { console.error(`railway-workers: ${error.message}`); process.exitCode = 1; });
}
