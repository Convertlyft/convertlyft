/**
 * ASK'S LANES — which model answers which kind of question (owner G5, 2026-10-31; CVL-646, Ask S3).
 *
 *   figures, help   openai/gpt-6-luna      backup anthropic/claude-haiku-5.5
 *   why, do         openai/gpt-6.1-terra   backup anthropic/claude-sonnet-5.5
 *   hard            openai/gpt-6.1-sol     backup anthropic/claude-sonnet-5.5
 *
 * These are the picks the kill test starts with; a lane that loses it tries its backup next (G5). Which lane a
 * question takes is the router's job (S6, Jev). Until the router lands every question takes the why lane, which is
 * also G14's answer when Jev is unreachable. Stepping up a lane on an empty or failed answer is S6's too.
 *
 * KEPT BESIDE THE OWNER-LOCKED ROSTER, NOT IN IT (packages/db/src/operator-routing.ts). The roster's classes are a
 * typed Record that other modules index by class; Ask's lanes are a separate decision (G5) with backups the roster has
 * no slot for. The roster's bans still hold here: `assertRoutingIntegrity` runs over this map at import, so a lane can
 * never name a banned or SEO-barred model, or carry a window under the floor.
 */
import { assertRoutingIntegrity, MIN_RUN_OUTPUT_TOKENS, type RunModelConfig } from '../../../packages/db/src/operator-routing.ts';

export const ASK_LANE_NAMES = ['figures', 'help', 'why', 'do', 'hard'] as const;
export type AskLaneName = (typeof ASK_LANE_NAMES)[number];

export interface AskLane {
  model: string;
  backup: string;
  /** OpenRouter's reasoning effort, for the models that take one. */
  reasoningEffort: 'low' | 'medium' | null;
  /** One call's output ceiling. Reasoning tokens count inside it on OpenRouter (operator-routing.ts `ask`). */
  minOutputTokens: number;
}

const LUNA: AskLane = { model: 'openai/gpt-6-luna', backup: 'anthropic/claude-haiku-5.5', reasoningEffort: 'low', minOutputTokens: MIN_RUN_OUTPUT_TOKENS };
const TERRA: AskLane = { model: 'openai/gpt-6.1-terra', backup: 'anthropic/claude-sonnet-5.5', reasoningEffort: 'low', minOutputTokens: MIN_RUN_OUTPUT_TOKENS };
const SOL: AskLane = { model: 'openai/gpt-6.1-sol', backup: 'anthropic/claude-sonnet-5.5', reasoningEffort: 'low', minOutputTokens: MIN_RUN_OUTPUT_TOKENS };

export const ASK_LANES: Readonly<Record<AskLaneName, AskLane>> = {
  figures: LUNA,
  help: LUNA,
  why: TERRA,
  do: TERRA,
  hard: SOL,
};

/** The lane a question takes until the router (S6) picks one: G14's no-router lane. */
export const DEFAULT_LANE: AskLaneName = 'why';

/** The model a lane runs: its pick, or its backup when the kill test (or S6) asks for it. */
export function laneModel(lane: AskLaneName, opts: { backup?: boolean } = {}): string {
  return opts.backup ? ASK_LANES[lane].backup : ASK_LANES[lane].model;
}

/** Every model a lane can reach (pick and backup), in the roster's shape, for the roster's own integrity check. */
export const ASK_LANE_ROUTING: Readonly<Record<string, RunModelConfig>> = Object.fromEntries(
  Object.entries(ASK_LANES).flatMap(([name, l]) => [
    [`ask_lane_${name}`, { model: l.model, reasoningEffort: l.reasoningEffort, minOutputTokens: l.minOutputTokens }],
    [`ask_lane_${name}_backup`, { model: l.backup, reasoningEffort: null, minOutputTokens: l.minOutputTokens }],
  ]),
);

// The roster's bans, re-proved over every model a lane can reach, at import.
assertRoutingIntegrity(ASK_LANE_ROUTING);
