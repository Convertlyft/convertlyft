import type { AiAppCall, AiAppCallMark } from '@convertlyft/db';
import { TOOL_TITLES } from './mcp/tool-titles.gen';

/**
 * CVL-910 — one line of "What they did" in the AI apps room, as the browser gets it (owner, 14 Nov: plain words, the
 * time and the app's name; no raw tool names, no arguments).
 *
 * `what` is the tool's OWN title, the words the owner already reads in their AI app's tool list (tool-titles.gen.ts,
 * pinned to the registry). The raw tool name stops here. A tool with no title on file (one a newer door serves, or a
 * name that was never a tool) has no words: the page says its plain line for that, and nothing here invents any.
 */
export interface ActivityLine {
  at: string;
  app: string;
  what: string | null;
  mark: AiAppCallMark;
}

/** A title may name another tool in a bracket ("… (deprecated: use cvl_…)"). That bracket is not for an owner. */
const NAMES_A_TOOL = /\s*\([^()]*cvl_[^()]*\)/g;

export function activityLine(call: AiAppCall, titles: Readonly<Record<string, string>> = TOOL_TITLES): ActivityLine {
  const title = Object.hasOwn(titles, call.tool) ? titles[call.tool]! : null;
  const words = title === null ? null : title.replace(NAMES_A_TOOL, '').trim();
  return { at: call.at, app: call.app, what: words === null || words === '' || /cvl_/.test(words) ? null : words, mark: call.mark };
}
