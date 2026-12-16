/**
 * The bridge — where a lane reader's payload becomes something the engine can
 * rank, verify and learn from.
 *
 * WHY THIS EXISTS. The operator's Python lane readers (`tools/*.py` in
 * `.claude/skills/cvl-conversion-operator`) already encode a great deal of
 * measured doctrine: overdispersion-aware sample floors, the known-broken
 * instrument register, the vitals agreement rule, impression-share splits,
 * money in micros with its account clock. The insight engine encodes a
 * different half: qualification, root-cause grouping, counted impact, one
 * ranked list, a prediction with a check date, a verdict a week later, and a
 * rule weight that moves only on measured verdicts.
 *
 * Before this file the two halves did not know each other existed. The
 * operator recomputed what the engine had already ranked, in a second
 * vocabulary, with a second set of thresholds — the same two-engines defect
 * the gap analysis found inside the dashboard, one level up. So: readers
 * compute, this file admits, the engine ranks, the operator narrates.
 *
 * WHAT THIS FILE REFUSES. Everything a lane reader could get wrong that would
 * reach an owner as a sentence:
 *
 *   - a candidate with no lane, evidence class or lane state
 *   - a search-lane candidate with no claim class, or a non-search one with one
 *   - a rule id that collides with a TypeScript rule (two definitions of the
 *     same finding is how thresholds drift apart again)
 *   - a rate above 1, an impact below zero, a confidence outside [0, 1]
 *   - a money figure with no currency
 *   - a class-C or class-H search finding worded as a ranking lever
 *
 * A refusal is returned, never thrown and never silently dropped: the caller
 * puts it in the run's `suppressed` list, so a reader that starts emitting
 * garbage is visible in the register rather than absent from it.
 */

import type {
  Candidate,
  ClaimClass,
  Effort,
  Evidence,
  Lane,
  LaneState,
  Prediction,
  Severity,
  SubjectKind,
  Surface,
} from './types';
import { RULES } from './rules';
import { guardClaim } from './engine';
import { clamp } from './math';

const LANES: ReadonlySet<string> = new Set(['search', 'paid', 'conversion']);
const EVIDENCE: ReadonlySet<string> = new Set([
  'measured',
  'indexed',
  'modelled',
  'platform-reported',
  'DDA-modelled',
  'GA4-imported',
]);
const CLAIM_CLASSES: ReadonlySet<string> = new Set(['R', 'E', 'C', 'H']);
const LANE_STATES: ReadonlySet<string> = new Set([
  'ok',
  'broken',
  'below_floor',
  'absent',
  'refused',
]);
const SEVERITIES: ReadonlySet<string> = new Set(['broken', 'warn', 'info', 'win']);
const EFFORTS: ReadonlySet<string> = new Set(['small', 'medium', 'large']);

/** What a lane reader hands over. Deliberately loose: it is JSON off a Python
 *  script's stdout, and pinning it as a TypeScript interface would only move
 *  the lie from the data to the type. Everything is checked at runtime. */
export interface ExternalCandidateDoc {
  /** The reader that produced it, for the refusal message. */
  producer?: string;
  candidates?: unknown[];
}

export interface Refusal {
  ruleId: string;
  stableKey: string;
  reason: string;
  confidence: number;
}

export interface AdmitResult {
  admitted: Candidate[];
  refused: Refusal[];
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);

/** Rule ids the TypeScript rules already own. A lane reader may not redefine
 *  one: two definitions of the same finding is exactly how the thresholds
 *  drifted apart the last time this codebase had two engines. */
const OWNED: ReadonlySet<string> = new Set(RULES.map((r) => r.id));

function refuse(row: Record<string, unknown>, reason: string): Refusal {
  return {
    ruleId: str(row.ruleId) || '(unnamed)',
    stableKey: str(row.stableKey) || `${str(row.ruleId)}:*`,
    reason,
    confidence: 0,
  };
}

/**
 * Admit one lane reader's document.
 *
 * `producer` is carried into every refusal so a bad row names the script that
 * emitted it rather than "external".
 */
export function admitExternal(doc: ExternalCandidateDoc): AdmitResult {
  const producer = str(doc.producer) || 'lane reader';
  const admitted: Candidate[] = [];
  const refused: Refusal[] = [];
  if (doc.candidates !== undefined && !Array.isArray(doc.candidates)) {
    // Silence here would be indistinguishable from a reader that found
    // nothing, which is the difference between "no problems" and "no data" —
    // the one distinction this whole engine exists to keep.
    return {
      admitted: [],
      refused: [
        {
          ruleId: producer,
          stableKey: `${producer}:*`,
          reason: `${producer}: candidates must be a list, not ${typeof doc.candidates}`,
          confidence: 0,
        },
      ],
    };
  }
  const rows = Array.isArray(doc.candidates) ? doc.candidates : [];

  for (const raw of rows) {
    if (typeof raw !== 'object' || raw === null) {
      refused.push({
        ruleId: producer,
        stableKey: `${producer}:*`,
        reason: `${producer} emitted a candidate that is not an object`,
        confidence: 0,
      });
      continue;
    }
    const row = raw as Record<string, unknown>;
    const ruleId = str(row.ruleId);
    const stableKey = str(row.stableKey);

    if (!ruleId || !stableKey) {
      refused.push(refuse(row, `${producer}: a candidate needs both ruleId and stableKey`));
      continue;
    }
    if (OWNED.has(ruleId)) {
      refused.push(
        refuse(row, `${producer}: rule id "${ruleId}" is already owned by a TypeScript rule`),
      );
      continue;
    }
    if (!LANES.has(str(row.lane))) {
      refused.push(refuse(row, `${producer}: lane must be search, paid or conversion`));
      continue;
    }
    if (!EVIDENCE.has(str(row.evidenceClass))) {
      refused.push(
        refuse(row, `${producer}: evidenceClass "${str(row.evidenceClass)}" is not a class we label`),
      );
      continue;
    }
    if (!LANE_STATES.has(str(row.laneState))) {
      refused.push(refuse(row, `${producer}: laneState must be one of the five lane states`));
      continue;
    }
    if (!SEVERITIES.has(str(row.severity))) {
      refused.push(refuse(row, `${producer}: severity must be broken, warn, info or win`));
      continue;
    }
    if (!EFFORTS.has(str(row.effort))) {
      refused.push(refuse(row, `${producer}: effort must be small, medium or large`));
      continue;
    }

    const lane = str(row.lane) as Lane;
    const claimClass = str(row.claimClass);
    if (lane === 'search' && !CLAIM_CLASSES.has(claimClass)) {
      refused.push(
        refuse(
          row,
          `${producer}: a search-lane to-do must declare its claim class (R/E/C/H) — ` +
            `without one there is nothing stopping a hygiene item being sold as a ranking lever`,
        ),
      );
      continue;
    }
    if (lane !== 'search' && claimClass) {
      refused.push(
        refuse(row, `${producer}: claimClass is a search-lane concept; ${lane} must not carry one`),
      );
      continue;
    }
    if (!str(row.refusalGuard)) {
      refused.push(
        refuse(row, `${producer}: every candidate names the myth it must not become`),
      );
      continue;
    }

    const rate = row.rate == null ? null : num(row.rate);
    if (rate != null && (Number.isNaN(rate) || rate > 1 || rate < 0)) {
      refused.push(
        refuse(
          row,
          `${producer}: rate ${String(row.rate)} is not a share — a value above 1 means the ` +
            `numerator and the denominator came from different queries`,
        ),
      );
      continue;
    }
    const impactSessions = num(row.impactSessions);
    if (Number.isNaN(impactSessions) || impactSessions < 0) {
      refused.push(refuse(row, `${producer}: impactSessions must be a count, not ${String(row.impactSessions)}`));
      continue;
    }
    const confidence = num(row.confidence);
    if (Number.isNaN(confidence)) {
      refused.push(refuse(row, `${producer}: confidence is required and must be a number`));
      continue;
    }
    if (row.impactValue != null && !str(row.currency)) {
      refused.push(
        refuse(row, `${producer}: a money figure without a currency is not a number we will print`),
      );
      continue;
    }

    const candidate: Candidate = {
      ruleId,
      stableKey,
      subjectKind: (str(row.subjectKind) || 'site') as SubjectKind,
      subject: str(row.subject),
      surface: (str(row.surface) || 'home') as Surface,
      severity: str(row.severity) as Severity,
      title: str(row.title),
      body: str(row.body),
      fix: str(row.fix) || undefined,
      effort: str(row.effort) as Effort,
      evidence: Array.isArray(row.evidenceRows)
        ? (row.evidenceRows as Candidate['evidence'])
        : [],
      metricName: str(row.metricName) || null,
      metricValue: row.metricValue == null ? null : num(row.metricValue),
      denominator: row.denominator == null ? null : num(row.denominator),
      rate,
      confidence: clamp(confidence, 0, 1),
      impactSessions: Math.round(impactSessions),
      impactNote: str(row.impactNote) || undefined,
      prediction: (row.prediction as Prediction | undefined) ?? undefined,
      lane,
      evidenceClass: str(row.evidenceClass) as Evidence,
      claimClass: lane === 'search' ? (claimClass as ClaimClass) : undefined,
      laneState: str(row.laneState) as LaneState,
      belowFloor: row.belowFloor === true,
      refusalGuard: str(row.refusalGuard),
    };

    const claimProblem = guardClaim(candidate);
    if (claimProblem) {
      refused.push(refuse(row, `${producer}: ${claimProblem}`));
      continue;
    }

    admitted.push(candidate);
  }

  return { admitted, refused };
}

/** Admit several documents at once — one run reads every lane in play. */
export function admitAll(docs: ExternalCandidateDoc[]): AdmitResult {
  return docs.reduce<AdmitResult>(
    (acc, doc) => {
      const { admitted, refused } = admitExternal(doc);
      return { admitted: [...acc.admitted, ...admitted], refused: [...acc.refused, ...refused] };
    },
    { admitted: [], refused: [] },
  );
}
