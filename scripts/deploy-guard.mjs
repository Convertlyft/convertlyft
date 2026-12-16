#!/usr/bin/env node
/**
 * DEPLOY GUARD (CVL-388 S0c-4): after a deploy, prove the host serves the sha we shipped and that a
 * signed-in read works; if it does not, twice, put the previous deployment back and raise an alert.
 *
 *   node scripts/deploy-guard.mjs live   --host convertlyft.example                 # what the host serves now
 *   node scripts/deploy-guard.mjs ensure --host convertlyft.example --url <new>     # promote <new> if the host is not on it
 *   node scripts/deploy-guard.mjs check  --host convertlyft.example --sha <40 hex> --prev-url <url> --restore rollback
 *   node scripts/deploy-guard.mjs check  --host staging.convertlyft.example --sha … --prev-url … --restore alias
 *
 * `live` writes id/url/sha to $GITHUB_OUTPUT when set, so the workflow remembers the last good deployment
 * BEFORE it deploys. `ensure` exists because Vercel stops assigning the production domain to new deploys
 * after a rollback until something is promoted; without it the deploy after a rollback would fail its own
 * check and roll back again.
 *
 * WHAT `check` ASKS, each attempt (ATTEMPTS, DELAY_MS apart):
 *   1. the host's deployment carries meta.githubCommitSha == --sha (the CLI records it on every deploy);
 *   2. SMOKE: Pane 5's signed-in smoke, scripts/qa/post-deploy-smoke.mjs --base=<base> (13 read-only checks,
 * [removed when published: a note that named a real site or a private business detail]
 *      failed attempt. 2 means the smoke did NOT RUN (no token): a config error, not a broken deploy, so it
 *      never rolls back (that would undo every deploy until the secret exists); it alerts instead (Pane 5).
 *   3. INGEST: POST /api/ingest '{}' with a browser User-Agent answers 400/401/422 (present, validating, storing
 *      nothing), the same required probe verify-deploy.mjs makes: every customer tag posts there.
 * ONLY THESE THREE ROLL BACK (Orchestrator 2026-10-20). verify-deploy.mjs's other probes (the dogfood tag string,
 * marketing pages) run after this step and fail the job without a rollback: a cosmetic probe must never undo a
 * working deploy (a stale tag-string probe failed 1/141 on 10-20 with the site fine).
 * Both attempts failing restores --prev-url (`vercel rollback` for production, `vercel alias set` for the
 * staging host), reads the host back, alerts (CVA relay hook + ops bot, both optional) and exits 1.
 * --force-fail makes every attempt fail: the drill (deploy-guard-drill.yml) proves the restore on staging.
 *
 * It prints no secret: the PAT, tokens and hook secret are read from the environment by name.
 */
import { createHash, createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { argv, env } from 'node:process';
import { pathToFileURL } from 'node:url';

export const ATTEMPTS = 2;
export const DELAY_MS = 60_000;
const VERCEL_CLI = 'vercel@59.1.4';

export const SMOKE_SCRIPT = 'scripts/qa/post-deploy-smoke.mjs';

/** Pane 5's smoke, run as a child: { ok } on exit 0; { notRun } on exit 2 (no token); else why it failed. */
export function runSmoke(base, run = execFileSync, exists = existsSync) {
  // Pane 4, PRE-PASS #1204: the smoke lands in its own PR. Missing is "did not run" (alert), never a rollback of every deploy.
  if (!exists(SMOKE_SCRIPT)) return { ok: true, notRun: `signed-in smoke did not run: ${SMOKE_SCRIPT} is not in this build` };
  try {
    run('node', [SMOKE_SCRIPT, `--base=${base}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    return { ok: true };
  } catch (e) {
    const said = `${e.stdout ?? ''}${e.stderr ?? ''}`.trim().split('\n').slice(-4).join(' / ').slice(0, 400);
    if (e.status === 2) return { ok: true, notRun: `signed-in smoke did not run (exit 2): ${said}` };
    return { ok: false, why: `signed-in smoke exited ${e.status ?? 'abnormally'}: ${said}` };
  }
}

export function parseArgs(args) {
  const out = { mode: args[0] };
  for (let i = 1; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--force-fail') out.forceFail = true;
    else if (a.startsWith('--')) out[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = args[(i += 1)];
  }
  return out;
}

/** The deployment a host serves: { id, url, sha } (sha null when the deploy recorded none). */
export async function live(host, { fetchFn = fetch, token = env.VERCEL_TOKEN, team = env.VERCEL_ORG_ID } = {}) {
  const r = await fetchFn(`https://api.vercel.com/v13/deployments/${encodeURIComponent(host)}?teamId=${team}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!r.ok) throw new Error(`deploy-guard: reading ${host} answered ${r.status}`);
  const d = await r.json();
  return { id: d.id ?? null, url: d.url ? `https://${d.url}` : null, sha: d.meta?.githubCommitSha ?? null };
}

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

/** The tag's ingest door: null when it answers like a live, validating route; else what came back. */
export async function checkIngest(base, fetchFn = fetch) {
  try {
    const r = await fetchFn(`${base}/api/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': BROWSER_UA }, body: '{}' });
    return [400, 401, 422].includes(r.status) ? null : `/api/ingest answered ${r.status}, wanted 400/401/422`;
  } catch (e) {
    return `/api/ingest: ${String(e?.message ?? e).slice(0, 120)}`;
  }
}

/** One attempt: what failed (empty = healthy), and why the smoke did not run, if it did not. */
export async function attempt({ host, sha, base, forceFail }, deps) {
  if (forceFail) return { problems: ['forced failure (--force-fail, drill)'], notRun: null };
  const problems = [];
  const now = await deps.live(host);
  if (now.sha !== sha) problems.push(`${host} serves ${now.sha ?? 'no recorded sha'}, not ${sha}`);
  const ingest = await deps.ingest(base);
  if (ingest) problems.push(ingest);
  const smoke = await deps.smoke(base);
  if (!smoke.ok) problems.push(smoke.why);
  return { problems, notRun: smoke.notRun ?? null };
}

export function signHook(secret, timestamp, body) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** CVA relay (signed, as packages/db/src/ops-alert-hook.ts) and the ops bot. Both optional, both best-effort. */
export async function alert(text, { fetchFn = fetch, e = env, now = Date.now() } = {}) {
  const sent = [];
  if (e.CVL_ALERTS_HOOK_URL && e.CVL_ALERTS_HOOK_SECRET) {
    const at = new Date(now).toISOString();
    // The relay's event shape (cvl-alerts-relay.mjs readEvent): v 1, a 64-hex event id, rule, kind, P1..P3, text.
    const eventId = createHash('sha256').update(JSON.stringify(['deploy_guard', at, text])).digest('hex');
    const body = JSON.stringify({ v: 1, event_id: eventId, rule: 'deploy_guard', kind: 'event', priority: 'P1', group: null, dedup_key: `deploy_guard:${at}`, text: text.slice(0, 4000) });
    const ts = String(Math.floor(now / 1000));
    const r = await fetchFn(e.CVL_ALERTS_HOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-cvl-timestamp': ts, 'x-cvl-signature': signHook(e.CVL_ALERTS_HOOK_SECRET, ts, body) },
      body,
    }).catch(() => null);
    sent.push(`cva ${r?.status ?? 'unreachable'}`);
  }
  if (e.OPS_TELEGRAM_BOT_TOKEN && e.OPS_TELEGRAM_CHAT_ID) {
    const r = await fetchFn(`https://api.telegram.org/bot${e.OPS_TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: e.OPS_TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
    }).catch(() => null);
    sent.push(`telegram ${r?.status ?? 'unreachable'}`);
  }
  return sent;
}

/** The check: ATTEMPTS tries; on failure restore --prev-url, read the host back, alert. Returns the exit code. */
export async function check(opts, deps) {
  const failures = [];
  for (let i = 1; i <= ATTEMPTS; i += 1) {
    const { problems, notRun } = await attempt(opts, deps);
    if (problems.length === 0) {
      if (notRun) {
        const text = `deploy-guard: ${opts.host} serves ${opts.sha.slice(0, 9)}, but ${notRun}. Nothing rolled back: set CVL_SMOKE_PAT. ${opts.runUrl ?? ''}`;
        deps.log(text);
        await deps.alert(text);
        return 0;
      }
      deps.log(`deploy-guard: attempt ${i} healthy: ${opts.host} serves ${opts.sha}, the signed-in smoke passed.`);
      return 0;
    }
    failures.push(`attempt ${i}: ${problems.join('; ')}`);
    deps.log(`deploy-guard: ${failures.at(-1)}`);
    if (i < ATTEMPTS) await deps.sleep(DELAY_MS);
  }
  if (!opts.prevUrl) {
    await deps.alert(`deploy-guard: ${opts.host} failed its checks twice and there is NO previous deployment to restore. ${failures.join(' | ')} ${opts.runUrl ?? ''}`);
    return 1;
  }
  deps.restore(opts.restore, opts.prevUrl, opts.host);
  const back = await deps.live(opts.host);
  const restored = back.url === opts.prevUrl;
  const text = `deploy-guard: ${opts.host} failed its checks twice for ${opts.sha.slice(0, 9)} and was ${restored ? 'RESTORED' : 'NOT restored'} to ${opts.prevUrl} (serves ${back.sha?.slice(0, 9) ?? '?'}). ${failures.join(' | ')} ${opts.runUrl ?? ''}`;
  deps.log(text);
  deps.log(`deploy-guard: alert ${(await deps.alert(text)).join(', ') || 'not sent (no hook or bot configured)'}`);
  return 1;
}

function vercel(args) {
  execFileSync('npx', ['--yes', VERCEL_CLI, ...args, `--token=${env.VERCEL_TOKEN}`, `--scope=${env.VERCEL_ORG_ID}`], { stdio: 'inherit' });
}

export function restoreWith(run = vercel) {
  return (how, prevUrl, host) => {
    if (how === 'rollback') run(['rollback', prevUrl, '--yes']);
    else if (how === 'alias') run(['alias', 'set', prevUrl, host]);
    else throw new Error(`deploy-guard: --restore rollback|alias, not ${how}`);
  };
}

async function main(args = argv.slice(2)) {
  const o = parseArgs(args);
  if (!o.host) throw new Error('deploy-guard: --host is required');
  if (o.mode === 'live') {
    const d = await live(o.host);
    console.log(`deploy-guard: ${o.host} serves ${d.url} (${d.sha ?? 'no sha'})`);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `prev_url=${d.url ?? ''}\nprev_sha=${d.sha ?? ''}\n`);
    return 0;
  }
  if (o.mode === 'ensure') {
    const d = await live(o.host);
    if (d.url === o.url) return 0;
    console.log(`deploy-guard: ${o.host} serves ${d.url}, not ${o.url}: promoting (a rollback stops automatic assignment)`);
    vercel(['promote', o.url, '--yes']);
    return 0;
  }
  if (o.mode === 'check') {
    if (!/^[0-9a-f]{40}$/.test(o.sha ?? '')) throw new Error('deploy-guard: --sha <40 hex> is required');
    return check(
      { host: o.host, sha: o.sha, base: o.base ?? `https://${o.host}`, prevUrl: o.prevUrl || null, restore: o.restore ?? 'rollback', forceFail: o.forceFail, runUrl: env.RUN_URL },
      {
        live: (h) => live(h),
        smoke: (base) => runSmoke(base),
        ingest: (base) => checkIngest(base),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        restore: restoreWith(),
        alert: (t) => alert(t),
        log: (l) => console.log(l),
      },
    );
  }
  throw new Error('deploy-guard: live | ensure | check');
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 2; });
}
