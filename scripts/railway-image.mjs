/**
 * CVL-770: ONE IMAGE FOR THE RAILWAY JOB SERVICES. Each deployed commit is built once (deploy-prod's `image` job, the
 * [removed when published: a note that named a real site or a private business detail]
 * own start command and variables, instead of Railway building the repo for each service (about 40 builds per
 * deploy; 3 Nov: 38 queued, ask-worker behind them).
 *
 * PINNED BY DIGEST (#2146 security review): every deploy names `<image>:<sha>@sha256:<digest>`, the digest the image
 * job pushed (its output; the fleet run gets it from that run's `jobs-image` artifact). A tag can be moved; a digest
 * cannot, and Railway deploys the digest (canary 3 Nov: the same tag with another digest deployed that other image;
 * meta.image keeps the whole reference, meta.imageDigest the digest).
 *
 * THE SWITCH, RAILWAY_IMAGE_DEPLOY (the Orchestrator's): unset or 'off' → every service builds from the repo, as before;
 * 'on' → every job service runs the image; otherwise a comma list of service names (the flip order: one *\/N cron, then
 * all of them, then ask-worker). It is also the kill switch: each deploy puts the service's source where the switch says,
 * so taking a name out sends that service back to the repo build on its next deploy.
 *
 * What Railway does (canaries, 3 Nov, project token): setting source.image deploys nothing by itself;
 * serviceInstanceDeployV2 with NO commit deploys the service's CURRENT image; setting source.image on a repo-built
 * service drops the repo, and setting source.repo drops the image; registryCredentials may be set. An image deployment's
 * meta has image and imageDigest but NO commitHash, and the container has no RAILWAY_GIT_COMMIT_SHA: so the sha is read
 * from the reference (deployedShaOf) and written as a literal variable.
 *
 * Importable, no side effects. Prints no secret: the registry login (GHCR_PULL_USER, GHCR_PULL_TOKEN: the owner's
 * [removed when published: a note that named a real site or a private business detail]
 */
import { createHash } from 'node:crypto';
import { env } from 'node:process';

export const IMAGE = 'ghcr.io/Convertlyft/convertlyft-jobs';
export const REPO = 'Convertlyft/convertlyft';
const SHA = /^[0-9a-f]{40}$/;
const REF = /^ghcr\.io\/no_default_login\/convertlyft-jobs:([0-9a-f]{40})@(sha256:[0-9a-f]{64})$/;
export const REVISION_LABEL = 'org.opencontainers.image.revision';

/** `<image>:<sha>@<digest>` taken apart, or null when it is anything else (no digest, another image, a short sha). */
export function parseRef(ref) {
  const m = REF.exec(String(ref ?? ''));
  return m ? { sha: m[1], digest: m[2] } : null;
}

/** The commit a deployment runs: its git build's commitHash, or the 40-hex tag of our image. Anything else: null. */
export function deployedShaOf(meta) {
  if (meta?.commitHash) return meta.commitHash;
  const image = String(meta?.image ?? '');
  if (!image.startsWith(`${IMAGE}:`)) return null;
  const tag = image.slice(IMAGE.length + 1).split('@')[0];
  return SHA.test(tag) ? tag : null;
}

/** Does the switch put this service on the image? */
export function imageWanted(name, setting = env.RAILWAY_IMAGE_DEPLOY) {
  const v = String(setting ?? '').trim();
  if (!v || v === 'off') return false;
  if (v === 'on') return true;
  return v.split(',').map((s) => s.trim()).includes(name);
}

/** The registry login Railway pulls the private image with. */
export function registryCredentials(e = env) {
  if (!e.GHCR_PULL_USER || !e.GHCR_PULL_TOKEN) throw new Error('GHCR_PULL_USER and GHCR_PULL_TOKEN (read:packages) are required to deploy the image');
  return { username: e.GHCR_PULL_USER, password: e.GHCR_PULL_TOKEN };
}

const MANIFESTS = 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.docker.distribution.manifest.list.v2+json';

/**
 * Is `ref` in the registry, and is it this commit? Read by DIGEST (the bytes are hashed and must match it), then its
 * config's revision label must be the ref's sha (the Dockerfile sets it from the build's SHA). Asked before a fleet
 * deploys it, so a failed or foreign image never reaches 40 services. True, or throws saying which check failed.
 */
export async function imageVerified(ref, { credentials = registryCredentials(), fetchImpl = fetch } = {}) {
  const want = parseRef(ref);
  if (!want) throw new Error(`not a digest-pinned jobs image reference: ${String(ref).slice(0, 120)}`);
  const basic = Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64');
  const t = await fetchImpl(`https://ghcr.io/token?scope=repository:${IMAGE.slice('ghcr.io/'.length)}:pull`, { headers: { authorization: `Basic ${basic}` } });
  if (!t.ok) throw new Error(`ghcr.io refused the pull login (${t.status})`);
  const { token } = await t.json();
  const base = `https://ghcr.io/v2/${IMAGE.slice('ghcr.io/'.length)}`;
  const get = async (path, digest) => {
    const r = await fetchImpl(`${base}/${path}/${digest}`, { headers: { authorization: `Bearer ${token}`, accept: MANIFESTS } });
    if (r.status === 404) throw new Error(`${digest.slice(0, 19)} is not in the registry`);
    if (!r.ok) throw new Error(`ghcr.io answered ${r.status} for ${digest.slice(0, 19)}`);
    const body = Buffer.from(await r.arrayBuffer());
    if (`sha256:${createHash('sha256').update(body).digest('hex')}` !== digest) throw new Error(`the registry's bytes for ${digest.slice(0, 19)} do not hash to it`);
    return JSON.parse(body.toString('utf8'));
  };
  let manifest = await get('manifests', want.digest);
  if (Array.isArray(manifest.manifests)) {
    const amd = manifest.manifests.find((m) => m.platform?.os === 'linux' && m.platform?.architecture === 'amd64');
    if (!amd) throw new Error(`${want.digest.slice(0, 19)} has no linux/amd64 image`);
    manifest = await get('manifests', amd.digest);
  }
  const config = await get('blobs', manifest.config?.digest ?? '');
  const revision = config?.config?.Labels?.[REVISION_LABEL];
  if (revision !== want.sha) throw new Error(`${want.digest.slice(0, 19)} is labelled ${String(revision ?? 'nothing').slice(0, 12)}, not ${want.sha.slice(0, 8)}`);
  return true;
}

const UPDATE = 'mutation($s:String!,$e:String!,$i:ServiceInstanceUpdateInput!){serviceInstanceUpdate(serviceId:$s,environmentId:$e,input:$i)}';
const SOURCE = 'query($s:String!,$e:String!){serviceInstance(serviceId:$s,environmentId:$e){source{image repo}}}';
const VARS = 'query($p:String!,$e:String!,$s:String!){variables(projectId:$p,environmentId:$e,serviceId:$s,unrendered:true)}';
const UPSERT = 'mutation($i:VariableCollectionUpsertInput!){variableCollectionUpsert(input:$i)}';

/** Put the service's source where `want` says ({ image } or { repo }) and read it back; throws when it does not stick. */
async function setSource(gql, s, e, name, want, credentials) {
  await gql(UPDATE, { s, e, i: { source: want, ...(credentials ? { registryCredentials: credentials } : {}) } });
  const src = (await gql(SOURCE, { s, e }))?.serviceInstance?.source ?? {};
  const ok = want.image ? src.image === want.image && !src.repo : src.repo === want.repo && !src.image;
  if (!ok) throw new Error(`${name}: source did not read back as ${want.image ? 'the image' : 'the repo'}; nothing deployed`);
}

/**
 * Deploy one service at `sha` and return the deployment id. `imageRef` (a digest-pinned reference to this sha) puts it
 * on the image; null builds it from the repo.
 *   image: CONVERTLYFT_DEPLOYED_SHA as a literal, source.image = the reference (with the registry login), both read
 *          back, then serviceInstanceDeployV2 with no commit (it deploys the current image).
 *   repo:  a service still on the image goes back to the repo first (read back); a job service (`ownSha` false) also gets
 *          its `${{RAILWAY_GIT_COMMIT_SHA}}` reference back, as railway-fleet set it. Then serviceInstanceDeployV2 at `sha`.
 * `ownSha`: the caller writes CONVERTLYFT_DEPLOYED_SHA itself (ask-worker, railway-workers.mjs), so the repo path leaves it.
 * A bad sha or reference, or a read-back that does not match, throws before anything is deployed.
 */
export async function deployAt({ gql, projectId, environmentId, service, sha, imageRef = null, ownSha = false, credentials }) {
  if (!SHA.test(sha ?? '')) throw new Error('a full 40-hex sha is required');
  if (imageRef && parseRef(imageRef)?.sha !== sha) throw new Error(`${service.name}: the image reference is not a digest-pinned ${sha.slice(0, 8)}; nothing deployed`);
  const s = service.id;
  const e = environmentId;
  if (imageRef) {
    const login = credentials ?? registryCredentials();
    await gql(UPSERT, { i: { projectId, environmentId: e, serviceId: s, variables: { CONVERTLYFT_DEPLOYED_SHA: sha }, skipDeploys: true } });
    await setSource(gql, s, e, service.name, { image: imageRef }, login);
    if ((await gql(VARS, { p: projectId, e, s }))?.variables?.CONVERTLYFT_DEPLOYED_SHA !== sha) throw new Error(`${service.name}: CONVERTLYFT_DEPLOYED_SHA did not read back as ${sha.slice(0, 8)}; nothing deployed`);
    return (await gql('mutation($s:String!,$e:String!){serviceInstanceDeployV2(serviceId:$s,environmentId:$e)}', { s, e }))?.serviceInstanceDeployV2;
  }
  if ((await gql(SOURCE, { s, e }))?.serviceInstance?.source?.image) {
    await setSource(gql, s, e, service.name, { repo: REPO });
    if (!ownSha) await gql(UPSERT, { i: { projectId, environmentId: e, serviceId: s, variables: { CONVERTLYFT_DEPLOYED_SHA: '${{RAILWAY_GIT_COMMIT_SHA}}' }, skipDeploys: true } });
  }
  return (await gql('mutation($s:String!,$e:String!,$c:String!){serviceInstanceDeployV2(serviceId:$s,environmentId:$e,commitSha:$c)}', { s, e, c: sha }))?.serviceInstanceDeployV2;
}

/**
 * Point the service's source back at what the deployment `meta` ran: our image reference, or the repo. A rollback
 * (railway-workers) puts an older deployment back; without this the source would still name the newer image.
 */
export async function restoreSource({ gql, environmentId, service, meta }) {
  // Only a digest-pinned reference of ours goes back on the image (#2146 review note); anything else, the repo.
  const want = parseRef(meta?.image) ? { image: String(meta.image) } : { repo: REPO };
  // Already there (a repo-built worker with the switch off): nothing is sent, exactly as before this change. Whether
  // setting a source can start a deployment by itself is canary 4's question (Ask Lead i); this keeps it to real moves.
  const now = (await gql(SOURCE, { s: service.id, e: environmentId }))?.serviceInstance?.source ?? {};
  if (want.image ? now.image === want.image && !now.repo : now.repo === want.repo && !now.image) return { ...want, unchanged: true };
  await setSource(gql, service.id, environmentId, service.name, want);
  return want;
}
