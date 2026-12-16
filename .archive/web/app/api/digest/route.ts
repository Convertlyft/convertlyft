import { funnelTemplateOf, getDb } from '@convertlyft/db';
import { authErrorResponse, authenticateReader } from '../../../lib/auth';
import { dayLabel, quietSummary, renderFinding, type RenderedFinding } from '../../../lib/digest-copy';
import { findingFixInstruction } from '../../../lib/fix-instructions';

/**
 * GET /api/digest — the Insight digest panel's read (CVL-74 / S11).
 *
 * It serves the workspace's NEWEST stored digest and composes the wording
 * here, from the structured findings the nightly job stored. Three states,
 * and the view never has to invent a fourth:
 *
 *   pending  — the job has not written a row for this workspace yet, so the
 *              panel says the first digest arrives tomorrow at 06:00 UTC.
 *   quiet    — a real digest with nothing to report. It names what was
 *              watched (PRD A4b); it is never an empty panel and never a
 *              fabricated zero.
 *   findings — one row per finding, each with its next-step line and its one
 *              primary action (PRD A4c/A4d).
 *
 * There is deliberately NO window or filter here. The digest is a daily
 * appointment computed over fixed windows by the job; accepting the section
 * filter bar's params would either no-op silently or promise a re-computation
 * this endpoint cannot do — exactly the failure PRD A1 / panel-v2 H4 forbid.
 *
 * Auth: the reader model (secret_key OR an account that is a member of the
 * session workspace) — member -> 200, cross-tenant -> 403.
 */

export type DigestState = 'pending' | 'quiet' | 'findings';

/**
 * A finding plus the paste-ready message its owner can hand to whoever built
 * the site (CVL-78 / T3). It rides on the row rather than behind a second
 * request: it is templated from fields the row already carries, so a fetch to
 * produce it would be a round trip for a string interpolation.
 *
 * The panel renders it BEHIND the row's disclosure — never as a second primary
 * action competing with the deep link (PRD A4d).
 */
export interface DigestFindingRow extends RenderedFinding {
  fix_instruction: string;
}

export interface DigestResponse {
  state: DigestState;
  digest_date: string | null;
  /** "15 Jul" — composed here with the rest of the wording, so the panel can
   *  stay a pure renderer and never pull the db package into the browser. */
  day_label: string | null;
  /** The job's own "as of" — the freshness stamp under the header. */
  as_of: string | null;
  findings: DigestFindingRow[];
  /** One sentence naming what was watched; present only in the quiet state. */
  quiet: string | null;
  watched: unknown;
}

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'reports:read');
  if (!auth.ok) return authErrorResponse(auth);

  const db = await getDb();
  const stored = await db.latestDigest(auth.workspaceId);
  if (!stored) {
    const pending: DigestResponse = {
      state: 'pending',
      digest_date: null,
      day_label: null,
      as_of: null,
      findings: [],
      quiet: null,
      watched: null,
    };
    return Response.json(pending);
  }

  // Which wording the builder instructions use — one small read, and only when
  // there is a stored digest to attach them to.
  const template = await funnelTemplateOf(db.rawDriver(), auth.workspaceId);
  const findings: DigestFindingRow[] = stored.findings.map((finding) => ({
    ...renderFinding(finding, stored.digest_date),
    fix_instruction: findingFixInstruction(finding, stored.digest_date, template),
  }));
  const body: DigestResponse = {
    state: findings.length > 0 ? 'findings' : 'quiet',
    digest_date: stored.digest_date,
    day_label: dayLabel(stored.digest_date),
    as_of: stored.computed_at,
    findings,
    quiet: findings.length > 0 ? null : quietSummary(stored.watched, stored.digest_date),
    watched: stored.watched,
  };
  return Response.json(body);
}
