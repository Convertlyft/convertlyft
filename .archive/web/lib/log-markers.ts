/**
 * CVL-314 — WHERE EACH `[cvl-*]` LINE GOES, AND HOW TO GET IT BACK.
 *
 * Six diagnostics were written with a deliberately greppable marker, and
 * nothing greps. That is a design decision that only pays off if something
 * reads the other end, and until this file nothing said what the other end
 * was — so `[cvl-audit]`, the line that fires when the credential audit trail
 * silently stops recording, was being written into a stream nobody could
 * name.
 *
 * THE SINK IS NOT NEW AND COSTS NOTHING. Vercel keeps runtime logs for a
 * deployment and serves them over the API the project token already has.
 * Measured 2026-08-19: `GET /api/digest/unsubscribe` with no token at
 * 20:39:38.509Z, and `vercel logs <dpl> --json` returned
 *
 *   {"level":"warn","message":"[cvl-unsubscribe] unsubscribe_token_invalid
 *     reason=no_token method=GET","requestPath":"/api/digest/unsubscribe",
 *     "responseStatusCode":400,"environment":"production"}
 *
 * carrying the method, the path and the status beside the line. A log drain
 * (Datadog, Axiom, S3) would add retention and a monthly bill; this board does
 * not set prices, so the free sink that already exists is what is recorded
 * here, WITH its limit stated rather than discovered:
 *
 *   RETENTION IS SHORT AND PER-DEPLOYMENT. These are live runtime logs, not an
 *   archive. A line is retrievable for roughly an hour and only against the
 *   deployment that wrote it — a redeploy moves the address. Anything that has
 *   to be answerable tomorrow is a ROW, not a log line, which is why CVL-303's
 *   refusal counter is a table and this file is not proposing to replace it.
 *
 * TWO RUNTIMES, AND THAT IS THE POINT OF THE `sink` FIELD. `packages/db/src`
 * [removed when published: a note that named a real site or a private business detail]
 * be written in two places with two different ways to read it back. A reader
 * who greps Vercel for a line the digest cron wrote at 06:00Z finds nothing
 * and concludes it never happened.
 *
 * CVL-256 — NO PRODUCTION CALLER, and that is an answer rather than a promise
 * to wire it later. This file is DATA and its consumer is its own gate, by
 * design: importing a table of log prefixes into a route would put a list of
 * strings into a bundle to no purpose, and the thing that has to read it is the
 * test that fails when a marker is added without one. Same shape and same
 * reasoning as `env-manifest.ts`, which the orphan walker cannot tell from a
 * module somebody wrote and forgot — which is exactly what that gate exists to
 * make someone state.
 *
 * VALUES ARE NEVER IN A MARKER LINE. `unsubscribe/route.ts` states the rule —
 * "a log line is a place secrets go to be read later" — and the measured line
 * above carries a reason and a method and no token, no member and no id.
 */

export type LogSink =
  /** Written while serving a request on Vercel. `vercel logs <deployment>`. */
  | 'vercel-runtime'
  /* [removed when published: a note that named a real site or a private business detail] */
  | 'ops-vps-log'
  /** Written from `packages/db`, which BOTH runtimes import — so it lands in
   *  whichever one was running, and a reader has to check both. */
  | 'both';

export interface LogMarker {
  /** The bracketed prefix, exactly as it appears in the source. */
  marker: string;
  /** What a line under this marker is telling you. */
  means: string;
  sink: LogSink;
  /** The command that gets it back. One place, so nobody re-derives it. */
  retrieve: string;
}

const VERCEL = 'vercel logs <deployment-id> --json | grep MARKER   (deployment id from /v6/deployments?target=production)';
const OPSVPS = 'ssh ops-vps grep MARKER /var/log/cvl-*.log';
const BOTH = `${VERCEL}  AND  ${OPSVPS} — this one is written from packages/db, which both runtimes import`;

export const LOG_MARKERS: readonly LogMarker[] = [
  {
    marker: '[cvl-unsubscribe]',
    means: 'An unsubscribe link was refused, with the reason and the HTTP method. The counting version is the unsubscribe_refusals table (CVL-303); this line is the per-request detail behind a count.',
    sink: 'vercel-runtime',
    retrieve: VERCEL,
  },
  {
    marker: '[cvl-audit]',
    means: 'THE CREDENTIAL AUDIT TRAIL FAILED TO RECORD A CALL, and the call succeeded anyway. Written from two sites: the route wrapper and the store. A run of these means api_audit is missing rows nobody will notice.',
    sink: 'both',
    retrieve: BOTH,
  },
  {
    marker: '[cvl-receipt]',
    means: 'A RECEIPT FAILED TO WRITE while the figure it backs was served. cvl_check_claim resolves a claim by receipt_id, so a claim with no receipt cannot be checked.',
    sink: 'both',
    retrieve: BOTH,
  },
  {
    marker: '[cvl-digest]',
    means: 'The digest could not send or could not compute for one workspace. The digest_email_log row is the durable record; this is the reason behind it.',
    sink: 'both',
    retrieve: BOTH,
  },
  {
    marker: '[cvl-mcp]',
    means: 'The MCP transport refused or could not complete a call for a reason the JSON-RPC envelope does not carry.',
    sink: 'vercel-runtime',
    retrieve: VERCEL,
  },
  {
    marker: '[cvl-quota]',
    means: 'A quota bucket could not be read or written, so a call was let through or refused without the meter agreeing.',
    sink: 'vercel-runtime',
    retrieve: VERCEL,
  },
  {
    marker: '[cvl-db]',
    means: 'A driver-level fault: a pool error that would otherwise crash the process, caught and named.',
    sink: 'both',
    retrieve: BOTH,
  },
];
