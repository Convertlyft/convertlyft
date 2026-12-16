'use client';

import { useEffect, useState } from 'react';

/**
 * CVL-65 / S3 — the minimal path-rule editor inside the existing
 * stage-mapping UI (PRD story 5 / A3). Edits the page paths behind Interest
 * and Consideration: add, edit and remove pattern rows, saved through the
 * event_mappings write seam (PUT/DELETE /api/mappings, owner-only).
 * Forward-only, and the copy says so.
 */

type RuleType = 'path_pattern' | 'session_lookback';

interface MappingRow {
  event_key: string;
  stage_key: string;
  rule: { type: string; patterns?: string[] } | null;
}

/** One rule that matched nothing. The sentence is composed server-side from
 *  counts read out of the events table — this file renders it and never
 *  assembles a figure of its own. */
interface DeadRule {
  stage_key: string;
  patterns: string[];
  total_pageviews: number;
  sentence: string;
}

/** One stage's proposal. Every figure is a count the server read; this file
 *  renders them and composes none. */
interface Proposal {
  stage_key: string;
  stage_label: string;
  /** What accepting does to the rule that is there now (CVL-103 S5). */
  kind?: 'new' | 'replace' | 'update';
  /** Patterns the live rule already has. Carried, shown, never re-measured. */
  kept?: string[];
  patterns: string[];
  evidence: Array<{
    pattern: string;
    pageviews: number;
    visitors: number;
    children: number;
    intent_rate: number | null;
  }>;
}

interface StageRules {
  stage_key: 'interest' | 'consideration';
  type: RuleType;
  patterns: string[];
}

/** The stages whose page rules this editor owns. Their DISPLAY names come
 *  from the parent (the sibling control in the same disclosure renames them),
 *  never from a constant that would go stale on the first rename. */
const EDITABLE_STAGE_KEYS = ['interest', 'consideration'] as const;

/** The event_key these rules hang off — read and written as the same row. */
const RULE_EVENT_KEY = 'pageview';

export default function PathRuleEditor({
  stages,
  onSaved,
}: {
  stages: Array<{ stage_key: string; stage_name: string }>;
  onSaved: () => void;
}) {
  const [rules, setRules] = useState<StageRules[] | null>(null);
  /**
   * CVL-103 S1 — rules of THIS workspace that matched nothing at all over the
   * last fortnight, computed server-side and delivered on the read this
   * component already makes.
   *
   * It sits at the top of the editor because the editor is where the owner
   * fixes it: a finding on one screen and the control on another is a finding
   * they have to go and look for.
   */
  const [deadRules, setDeadRules] = useState<DeadRule[]>([]);
  /**
   * CVL-103 S3 — THE PROPOSAL CARD.
   *
   * Edit-before-accept, which is the product's only outright gap from the
   * 8-question flow audit (Q7): every row is a checkbox plus an editable field
   * pre-filled with the candidate, and one button applies the whole set. A row
   * can be unchecked or rewritten first, so accepting is one approval over a
   * list the owner has actually seen and can change.
   *
   * An edited value goes through the SAME write seam a hand-typed rule does, so
   * it gets the same validation, the same errors and the same refusal of a bare
   * `/`. There is no second write path and no second validator.
   */
  const [proposal, setProposal] = useState<Proposal[]>([]);
  /** Why there is no proposal, when the server says there is a why. */
  const [proposalReason, setProposalReason] = useState<string | null>(null);
  /** Per stage: which rows are ticked, and what each row's text now says. */
  const [picked, setPicked] = useState<Record<string, Record<string, boolean>>>({});
  const [edited, setEdited] = useState<Record<string, Record<string, string>>>({});
  /** Stages the owner has answered. Silence is a real answer and is respected
   *  for the rest of the visit — a proposal that reappears after being
   *  dismissed is a nag, and a nag trains people to click past the one time it
   *  matters. */
  const [dismissed, setDismissed] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [savingStage, setSavingStage] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/mappings')
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          body: {
            mappings: MappingRow[];
            dead_rules?: DeadRule[];
            proposal?: Proposal[];
            proposal_reason?: string | null;
          } | null,
        ) => {
        if (!body) return setRules([]);
        setDeadRules(body.dead_rules ?? []);
        const offered = body.proposal ?? [];
        setProposal(offered);
        setProposalReason(body.proposal_reason ?? null);
        // Everything starts ticked and unedited: the proposal IS the
        // recommendation, and making the owner tick five boxes to accept what
        // we just recommended is a form, not an approval.
        setPicked(
          Object.fromEntries(
            offered.map((row) => [
              row.stage_key,
              Object.fromEntries(row.patterns.map((pattern) => [pattern, true])),
            ]),
          ),
        );
        setEdited(
          Object.fromEntries(
            offered.map((row) => [
              row.stage_key,
              Object.fromEntries(row.patterns.map((pattern) => [pattern, pattern])),
            ]),
          ),
        );
        setRules(
          EDITABLE_STAGE_KEYS.map((stage_key) => {
            // Keyed by event_key too: save() writes back under RULE_EVENT_KEY,
            // so the row displayed must be that same row — otherwise a
            // non-pageview rule would be shown and then saved onto a different
            // mapping, leaving the original behind as a duplicate.
            const row = body.mappings.find(
              (m) =>
                m.stage_key === stage_key &&
                m.event_key === RULE_EVENT_KEY &&
                (m.rule?.type === 'path_pattern' || m.rule?.type === 'session_lookback'),
            );
            return {
              stage_key,
              type: (row?.rule?.type as RuleType) ?? 'path_pattern',
              patterns: row?.rule?.patterns ?? [],
            };
          }),
        );
      },
      )
      .catch(() => setRules([]));
  }, []);

  const labelOf = (stageKey: string): string =>
    stages.find((s) => s.stage_key === stageKey)?.stage_name ?? stageKey;

  function update(stageKey: string, patterns: string[]) {
    setRules((prev) =>
      prev ? prev.map((s) => (s.stage_key === stageKey ? { ...s, patterns } : s)) : prev,
    );
  }

  /**
   * Accept one stage's proposal: write exactly the patterns shown, through the
   * same seam the hand editor uses.
   *
   * REPLACE, NEVER MERGE. The rows on screen are the complete final list, so
   * this writes them as they stand — no union with what is already there, which
   * is what stops a pattern accumulating duplicates across two accepted
   * proposals. It is also one PUT for one stage: `applyTemplateMappings` would
   * delete every `pageview` mapping the template names — awareness, interest
   * and consideration together — and a proposal that touches one stage must
   * touch one row.
   */
  async function accept(row: Proposal): Promise<void> {
    const patterns = row.patterns
      .filter((pattern) => picked[row.stage_key]?.[pattern] !== false)
      .map((pattern) => (edited[row.stage_key]?.[pattern] ?? pattern).trim())
      .filter((pattern) => pattern.length > 0);
    if (patterns.length === 0) {
      setError('Tick at least one page rule, or choose "Not now".');
      return;
    }
    setError(null);
    setSavingStage(row.stage_key);
    const res = await fetch('/api/mappings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      // The stage's CURRENT rule type is kept — a `session_lookback` stays a
      // `session_lookback`. This proposes patterns, never a rule type.
      body: JSON.stringify({
        event_key: RULE_EVENT_KEY,
        stage_key: row.stage_key,
        rule: {
          type:
            rules?.find((stage) => stage.stage_key === row.stage_key)?.type ?? 'path_pattern',
          patterns,
        },
      }),
    }).catch(() => null);
    setSavingStage(null);
    if (!res || !res.ok) {
      // The seam's own words when it has them, so an edited pattern that fails
      // `validateStageRule` says exactly what a hand-typed one would.
      const body = (await res?.json().catch(() => null)) as
        | { errors?: Array<{ message?: string }> }
        | null;
      setError(body?.errors?.[0]?.message ?? 'We could not save that. Nothing has changed.');
      return;
    }
    setDismissed((prev) => ({ ...prev, [row.stage_key]: true }));
    update(row.stage_key, patterns);
    onSaved();
  }

  async function save(stage: StageRules) {
    const patterns = stage.patterns.map((p) => p.trim()).filter((p) => p.length > 0);
    if (patterns.some((p) => !p.startsWith('/'))) {
      setError('Every page path must start with "/" — for example /products/');
      return;
    }
    setError(null);
    setSavingStage(stage.stage_key);
    const body = { event_key: RULE_EVENT_KEY, stage_key: stage.stage_key, rule: { type: stage.type, patterns } };
    const res = await fetch('/api/mappings', {
      method: patterns.length === 0 ? 'DELETE' : 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null);
    setSavingStage(null);
    if (!res || !res.ok) {
      // The seam's own words when it has them (CVL-106: "/" is refused with
      // the section to write instead). A generic "check the paths" would send
      // the owner back to retype the exact path that was just rejected.
      const body: { errors?: Array<{ message?: string }> } | null = res
        ? await res.json().catch(() => null)
        : null;
      const reason = body?.errors?.find((e) => typeof e.message === 'string')?.message;
      setError(reason ?? 'That rule could not be saved. Check the paths and try again.');
      return;
    }
    update(stage.stage_key, patterns);
    onSaved();
  }

  if (rules === null) return <p className="muted small">Loading page rules…</p>;

  return (
    <div style={{ marginTop: 12 }}>
      <p className="muted small" style={{ marginBottom: 8 }}>
        Which pages count as {labelOf('interest')} and {labelOf('consideration')}. Applies to new
        traffic from now on — past visits keep the step they were counted at.
      </p>
      {/* THIN EVIDENCE -> NO PROPOSAL, WITH THE REASON STATED. One muted line,
          never a card: a card explaining that it has nothing to say is the
          thing the design bans. It shows only when nothing is being proposed,
          so it can never sit beside a proposal and contradict it. */}
      {proposalReason !== null && proposal.length === 0 ? (
        <p className="muted small" style={{ margin: '0 0 10px' }}>{proposalReason}</p>
      ) : null}
      {proposal
        .filter((row) => !dismissed[row.stage_key])
        .map((row) => (
          <div
            key={`proposal-${row.stage_key}`}
            className="banner-note"
            style={{ margin: '0 0 10px', padding: '10px 12px' }}
          >
            <p style={{ margin: '0 0 6px', fontSize: 14 }}>
              <strong>
                {row.kind === 'update'
                  ? `Your ${row.stage_label} step is missing some pages.`
                  : `These pages look like your ${row.stage_label} step.`}
              </strong>
            </p>
            {/* KEPT ROWS FIRST, AND THEY ARE ROWS LIKE ANY OTHER. Accepting
                writes `patterns`, which includes them — so a card that listed
                only the additions would be writing a rule it never showed. They
                are editable and untickable for the same reason: the owner is
                approving the whole final rule, not a delta. */}
            {[
              ...(row.kept ?? []).map((pattern) => ({ pattern, measured: null })),
              ...row.evidence.map((item) => ({ pattern: item.pattern, measured: item })),
            ].map(({ pattern, measured }) => (
              <div key={pattern} className="addrow" style={{ marginTop: 6 }}>
                <input
                  type="checkbox"
                  aria-label={`Use ${pattern}`}
                  checked={picked[row.stage_key]?.[pattern] !== false}
                  onChange={(e) =>
                    setPicked((prev) => ({
                      ...prev,
                      [row.stage_key]: {
                        ...(prev[row.stage_key] ?? {}),
                        [pattern]: e.target.checked,
                      },
                    }))
                  }
                />
                <input
                  className="input"
                  type="text"
                  aria-label={`Page rule for ${pattern}`}
                  value={edited[row.stage_key]?.[pattern] ?? pattern}
                  onChange={(e) =>
                    setEdited((prev) => ({
                      ...prev,
                      [row.stage_key]: {
                        ...(prev[row.stage_key] ?? {}),
                        [pattern]: e.target.value,
                      },
                    }))
                  }
                />
                {/* EVERY FIGURE IS A COUNT THE SERVER READ. No projection, no
                    estimate and no confidence score — a self-reported
                    confidence is not evidence and would sit here beside real
                    numbers pretending to be one. A kept pattern was not
                    measured by this run, so it says so instead of borrowing a
                    number from the row below it. */}
                <span className="muted small">
                  {measured === null
                    ? 'already in this rule'
                    : `${measured.pageviews.toLocaleString('en-US')} visits · ${measured.visitors.toLocaleString('en-US')} people${
                        measured.children > 0
                          ? ` · ${measured.children.toLocaleString('en-US')} pages`
                          : ''
                      }`}
                </span>
              </div>
            ))}
            {/* THE SAME FORWARD-ONLY SENTENCE THE EDITOR ALREADY SHOWS, so the
                two surfaces cannot drift into making different promises about
                history. */}
            <p className="muted small" style={{ margin: '8px 0 0' }}>
              Applies to new traffic from now on — past visits keep the step they were counted at.
            </p>
            <div className="addrow" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn2"
                disabled={savingStage === row.stage_key}
                onClick={() => void accept(row)}
              >
                {savingStage === row.stage_key ? 'Applying…' : 'Apply these'}
              </button>
              <button
                type="button"
                className="btn2"
                onClick={() => setDismissed((prev) => ({ ...prev, [row.stage_key]: true }))}
              >
                Not now
              </button>
            </div>
          </div>
        ))}

      {deadRules.map((dead) => (
        // AMBER, NOT RED. A rule that matches nothing is a LEAK — the step is
        // silently counting zero — and not a broken product
        // (`BRAND.md`: amber = leak/warn, red = broken). The owner's funnel is
        // working exactly as configured; the configuration is what is wrong.
        <p
          key={dead.stage_key}
          className="banner-note"
          style={{ margin: '0 0 8px', padding: '8px 12px', color: 'var(--amber)' }}
        >
          {dead.sentence}
        </p>
      ))}
      {error ? (
        // A refused save is a failed write — the red state, never a muted
        // banner (BRAND.md: red = broken).
        <p className="banner-note fail" style={{ margin: '0 0 8px', padding: '8px 12px' }}>
          {error}
        </p>
      ) : null}
      {rules.map((stage) => (
        <div key={stage.stage_key} style={{ marginBottom: 14 }}>
          <p style={{ margin: '0 0 4px', fontSize: 14 }}>
            <strong>{labelOf(stage.stage_key)}</strong>{' '}
            <span className="muted small">
              {stage.type === 'session_lookback'
                ? '— a second visit to one of these pages in the same session'
                : '— a visit to one of these pages'}
            </span>
          </p>
          {stage.patterns.length === 0 ? (
            <p className="muted small" style={{ margin: '0 0 6px' }}>
              No pages yet — add one to start counting this step.
            </p>
          ) : null}
          {stage.patterns.map((pattern, index) => (
            <div
              key={index}
              style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}
            >
              <input
                value={pattern}
                placeholder="/products/"
                maxLength={200}
                className="input"
                style={{ fontSize: 14, padding: '6px 10px' }}
                onChange={(e) => {
                  const next = [...stage.patterns];
                  next[index] = e.target.value;
                  update(stage.stage_key, next);
                }}
              />
              <button
                className="btn btn-ghost"
                style={{ padding: '4px 10px' }}
                aria-label={`Remove ${pattern || 'empty path'} from ${labelOf(stage.stage_key)}`}
                onClick={() => update(stage.stage_key, stage.patterns.filter((_, i) => i !== index))}
              >
                Remove
              </button>
            </div>
          ))}
          <div className="btn-row">
            <button
              className="btn btn-ghost"
              style={{ padding: '4px 10px' }}
              onClick={() => update(stage.stage_key, [...stage.patterns, ''])}
            >
              Add page path
            </button>
            <button
              className="btn"
              style={{ padding: '4px 12px' }}
              disabled={savingStage === stage.stage_key}
              onClick={() => save(stage)}
            >
              {savingStage === stage.stage_key ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
