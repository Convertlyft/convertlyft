#!/usr/bin/env node
/**
 * B7a (SPEED-SCALE-BUILD) — the edge rate rule on the four ingest lanes (rec1's
 * /api/replay/rec added 2026-10-19: the busiest lane was uncovered),
 * kept in the repo so the Vercel firewall is not configuration nobody can see.
 *
 *   node scripts/vercel-firewall.mjs --project <prj_…>            # dry run: prints the plan
 *   node scripts/vercel-firewall.mjs --project <prj_…> --apply    # inserts or updates the rule
 *
 * Reads VERCEL_TOKEN and VERCEL_TEAM from the environment (or the credentials
 * file the servers already read). Idempotent: the rule is found by name.
 *
 * WHY THESE NUMBERS. One visitor's tag sends an events batch every few seconds
 * and, on a replay-on site, a replay chunk about as often — well under a
 * request a second. 1,200 a minute per address (20 a second) leaves room for
 * an office or a mobile carrier putting many people behind one address, and
 * still stops a single machine flooding the functions and the pooler. The
 * per-key ceiling (B7b) and the per-sender throttles in the ingest functions
 * sit behind this; this is the edge floor, not the only limit.
 */
import { readFileSync } from 'node:fs';

export const RULE_NAME = 'cvl-ingest-ip-rate (B7a)';
export const INGEST_PATH_RE = '^/api/(ingest|replay/ingest|replay/rec|heatmap/ingest)$';
export const LIMIT_PER_MINUTE = 1200;

/** The rule body the Vercel firewall API takes. Pure, so a test can pin it. */
export function ingestRule(limit = LIMIT_PER_MINUTE) {
  return {
    name: RULE_NAME,
    description: 'Per-IP fixed window on the ingest lanes; 429 past the limit.',
    active: true,
    conditionGroup: [{ conditions: [{ type: 'path', op: 're', value: INGEST_PATH_RE }] }],
    action: {
      mitigate: {
        action: 'rate_limit',
        rateLimit: { algo: 'fixed_window', window: 60, limit, keys: ['ip'], action: 'rate_limit' },
        actionDuration: null,
      },
    },
  };
}

/**
 * CVL-SEC (owner-approved 2026-10-13) — the same edge floor on the sign-in
 * doors: password login, signup, join, verify, mfa, reset and the OAuth start
 * and callback. Not session (read on every page), logout, or hooks (Supabase's
 * own servers call those). A person signing in makes a handful of these; 30 a
 * minute per address leaves room for a shared office address and still stops
 * credential stuffing from one machine. The functions keep their own
 * per-instance limits (rate-limit.mjs); this one holds across instances.
 */
export const AUTH_RULE_NAME = 'cvl-auth-ip-rate';
export const AUTH_PATH_RE = '^/api/auth/(login|signup|join|verify|mfa|reset(/confirm)?|[a-z]+/(start|callback))$';
export const AUTH_LIMIT_PER_MINUTE = 30;

export function authRule(limit = AUTH_LIMIT_PER_MINUTE) {
  return {
    name: AUTH_RULE_NAME,
    description: 'Per-IP fixed window on the sign-in doors; 429 past the limit.',
    active: true,
    conditionGroup: [{ conditions: [{ type: 'path', op: 're', value: AUTH_PATH_RE }] }],
    action: {
      mitigate: {
        action: 'rate_limit',
        rateLimit: { algo: 'fixed_window', window: 60, limit, keys: ['ip'], action: 'rate_limit' },
        actionDuration: null,
      },
    },
  };
}

function env(name) {
  if (process.env[name]) return process.env[name];
  try {
    const line = readFileSync('C:/Users/you/.ai_credentials.env', 'utf8')
      .split(/\r?\n/)
      .find((l) => l.startsWith(`${name}=`));
    return line ? line.slice(name.length + 1).replace(/^["']|["']$/g, '') : undefined;
  } catch {
    return undefined;
  }
}

async function main(argv) {
  const project = argv[argv.indexOf('--project') + 1];
  const apply = argv.includes('--apply');
  if (!project || !project.startsWith('prj_')) throw new Error('--project prj_… is required');
  const token = env('VERCEL_TOKEN');
  const team = env('VERCEL_TEAM');
  if (!token || !team) throw new Error('VERCEL_TOKEN and VERCEL_TEAM are required');
  const api = async (path, init = {}) => {
    const res = await fetch(`https://api.vercel.com${path}${path.includes('?') ? '&' : '?'}teamId=${team}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  const active = await api(`/v1/security/firewall/config/active?projectId=${project}`);
  const limit = argv.includes('--limit') ? Number(argv[argv.indexOf('--limit') + 1]) : LIMIT_PER_MINUTE;
  for (const rule of [ingestRule(limit), authRule()]) {
    const existing = active.status === 200 ? (active.body?.rules ?? []).find((r) => r.name === rule.name) : undefined;
    const plan = existing ? { action: 'rules.update', id: existing.id, value: rule } : { action: 'rules.insert', id: null, value: rule };
    console.log(JSON.stringify({ project, firewall: active.status, plan }, null, 2));
    if (!apply) continue;
    const done = await api(`/v1/security/firewall/config?projectId=${project}`, { method: 'PATCH', body: JSON.stringify(plan) });
    console.log('apply', done.status, JSON.stringify(done.body).slice(0, 2000));
    if (done.status >= 300) process.exitCode = 1;
  }
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('vercel-firewall.mjs')) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
