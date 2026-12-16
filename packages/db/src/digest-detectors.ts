import type { PgDriver } from './driver';
import { channelReauthFindings } from './digest-detect-channels';
import { conversionFindings } from './digest-detect-conversion';
import { deadPages } from './digest-detect-dead-pages';
import { errorStateFindings } from './digest-detect-error-states';
import { newIssues } from './digest-detect-issues';
import { vitalsRegressions } from './digest-detect-vitals';
import { watchedNumbers } from './digest-detect-watched';
import {
  DIGEST_CHECKS,
  previousUtcDay,
  type DigestCheck,
  type DigestFinding,
  type DigestJobOptions,
  type DigestResult,
} from './digest';

/**
 * CVL-74 / S11 — the one function that runs the five detectors.
 *
 * A DETECTOR PER MODULE (`digest-detect-*.ts`). Each one is a query plus the
 * threshold rules that decide what it may say, and that density is exactly
 * where a missed branch hides — so each keeps its own file, its own reasoning
 * and its own imports, and this file stays the order they are read in.
 *
 * Read-only and side-effect free: persisting the result is `digest-store.ts`'s
 * job, so the engine can be exercised against a fixture without a write.
 */

/**
 * One workspace's digest for one day.
 *
 * Finding order is fixed and not by severity: leaks first (people leaving),
 * then new errors and errors that escalated or came back, then pages that got
 * slower, then pages nobody uses, then lifts. The morning read is the same
 * shape every morning.
 *
 * The funnel the stage math runs on is derived HERE, from the workspace id,
 * and is deliberately not a parameter — see `funnelStages`, whose tenant scope
 * is load-bearing for every query downstream of it.
 */
export async function computeDigest(
  db: PgDriver,
  workspaceId: string,
  opts: DigestJobOptions,
): Promise<DigestResult> {
  const digestDate = opts.digestDate ?? previousUtcDay(opts.asOf);
  // The new-issue window ends when the REPORTED DAY does, not when the job
  // ran. Without this a `--date=2026-06-01` backfill would store a row headed
  // 1 June carrying errors first seen ten weeks later, and a same-day repair
  // at 18:00 would quietly slide the window to 18:00 -> 18:00. On the default
  // nightly path `digestDate` is derived from `asOf`, so the window end stays
  // exactly `asOf` and nothing about 06:00 UTC changes.
  const issuesAsOf = opts.digestDate
    ? new Date(Date.parse(`${digestDate}T00:00:00.000Z`) + 86_400_000).toISOString()
    : opts.asOf;
  // CVL-863 (owner 24 Nov, "send and say so"): the seven checks settle on their own. One that fails is named in
  // watched.not_checked and gives no findings; the keys it owns are left out, never written as 0. With every check
  // failed, or without opts.allowPartial, the workspace fails as before (the first failure is thrown).
  const settled = await Promise.allSettled([
    conversionFindings(db, workspaceId, digestDate),
    vitalsRegressions(db, workspaceId, digestDate),
    newIssues(db, workspaceId, issuesAsOf),
    errorStateFindings(db, workspaceId, issuesAsOf),
    deadPages(db, workspaceId, digestDate),
    channelReauthFindings(db, workspaceId),
    watchedNumbers(db, workspaceId, digestDate),
  ] as const);
  const failed = DIGEST_CHECKS.filter((_, i) => settled[i]!.status === 'rejected');
  const firstFailure = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (firstFailure && (failed.length === DIGEST_CHECKS.length || !opts.allowPartial)) throw firstFailure.reason;
  const ok = <T>(r: PromiseSettledResult<T>): T | undefined => (r.status === 'fulfilled' ? r.value : undefined);
  const [conversion, vitals, issues, errorStates, dead, channels, watched] = [
    ok(settled[0]), ok(settled[1]), ok(settled[2]), ok(settled[3]), ok(settled[4]), ok(settled[5]), ok(settled[6]),
  ];

  // Broken channels sit right after broken pages (both are "something
  // stopped working"), before the slower/quieter observations.
  const findings: DigestFinding[] = [
    ...(conversion?.findings.filter((f) => f.type === 'leak') ?? []),
    ...(issues ?? []),
    ...(errorStates ?? []),
    ...(channels ?? []),
    ...(vitals ?? []),
    ...(dead ?? []),
    ...(conversion?.findings.filter((f) => f.type === 'lift') ?? []),
  ];

  const causes: Partial<Record<DigestCheck, string>> = {};
  DIGEST_CHECKS.forEach((check, i) => {
    const r = settled[i]!;
    if (r.status === 'rejected') causes[check] = String(r.reason).slice(0, 300);
  });
  return {
    workspace_id: workspaceId,
    digest_date: digestDate,
    computed_at: opts.asOf,
    findings,
    watched: {
      ...(watched ?? {}),
      ...(conversion ? { transitions_checked: conversion.checked, held_transition: conversion.held } : {}),
      ...(issues ? { new_issues: issues.length } : {}),
      ...(failed.length ? { not_checked: failed } : {}),
    },
    ...(failed.length ? { causes } : {}),
  };
}
