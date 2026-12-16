// CVL-1007: the workbench skills at run time, from skills.gen.js (built by scripts/build-skills.mjs from skills/).
// The same three uses as the product's Ask (apps/connect-server/lib/ask-skills.ts): a MENU the model reads, ROUTING
// that picks packs server-side from the owner's own words (never from tool answers or visitor text), and READ.
import { WB_SKILLS } from './skills.gen.js';

/** At most this many packs ride along with one question, as in the product's Ask. */
export const MAX_SKILLS_PER_TURN = 2;

/** One line per skill: its name and when to use it. */
export const skillMenu = () => WB_SKILLS.map((s) => `${s.name}: ${s.description}`).join('\n');

const escape = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ROUTED = new Map(WB_SKILLS.map((s) => [s.name, s.routing.map((p) => new RegExp(`(?:^|[^a-z0-9])${escape(p)}(?:e?s)?(?![a-z0-9])`))]));

/** The packs the owner's message asks for: by /name, or by a routing phrase. Capped. */
export function skillsFromMessage(message) {
  if (typeof message !== 'string' || !message.trim()) return [];
  const lower = message.toLowerCase().replace(/[‘’]/g, "'");
  const named = new Set(Array.from(lower.matchAll(/(?:^|\s)\/([a-z0-9-]+)(?=\s|$)/g), (m) => m[1]));
  return WB_SKILLS.filter((s) => named.has(s.name) || ROUTED.get(s.name).some((re) => re.test(lower))).slice(0, MAX_SKILLS_PER_TURN);
}

/** One skill's SKILL.md body, or one of its reference files. Null when there is no such skill or file. */
export function readSkill(name, file = null) {
  const s = WB_SKILLS.find((x) => x.name === name);
  if (!s) return null;
  if (!file) return `# ${s.name}\n\n${s.body}${Object.keys(s.references).length ? `\n\nReference files: ${Object.keys(s.references).join(', ')}` : ''}`;
  return s.references[file] ?? null;
}

export const skillNames = () => WB_SKILLS.map((s) => s.name);
