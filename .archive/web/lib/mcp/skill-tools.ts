import type { ToolOutputSchema } from '../../../../packages/tools/src/output-schemas';
import type { McpPrompt } from './builder';
import { PUBLIC_SKILLS } from './skills.gen';
import { readSkillFile, skillIndex, SKILL_URI_PREFIX } from './skills';
import { ToolFailure, type McpTool, type ToolContext } from './registry';

/**
 * Backlog 20 and 23 — the pinned skills by name, for clients that cannot read
 * MCP resources (subagents and many chat clients). Same text as the
 * `convertlyft://skills/` resources and `/.well-known/skills/`: `skills.ts`
 * reads the one pinned copy. No workspace data, so no scope.
 */

export const SKILLS_LIST = 'cvl_skills_list';
export const SKILL_READ = 'cvl_skill_read';

const NO_ARGS = { type: 'object' as const, properties: {} };

/** CVL-446 #18: which reads a text names that this connection's default tools/list leaves out and the caller can
 *  run. tool-surface.ts provides it at load (it imports this file, so this file cannot import it back). */
type UnlistedReads = (text: string, ctx: ToolContext) => string[];
let unlistedReads: UnlistedReads | null = null;
export function provideUnlistedReads(fn: UnlistedReads): void {
  unlistedReads = fn;
}

const listTool: McpTool = {
  name: SKILLS_LIST,
  title: 'List the Convertlyft skills',
  description:
    'The Convertlyft skills: step-by-step playbooks for jobs like spotting where people get stuck, fixing errors, auditing SEO or diagnosing a drop. ' +
    'Each has a name and when to use it; cvl_skill_read opens one.',
  inputSchema: NO_ARGS,
  scopes: [],
  class: 'read',
  keepFields: ['skills'],
  async run() {
    return { skills: skillIndex(), read_with: SKILL_READ, source: SKILL_URI_PREFIX };
  },
};

const readTool: McpTool = {
  name: SKILL_READ,
  title: 'Open a Convertlyft skill',
  description:
    'One Convertlyft skill, in full: its SKILL.md, or one of its reference files when the skill points to one, ' +
    'or one playbook section by its id (a to-do names its section as skill#PB-…). ' +
    'unlisted_reads: the reads the text names that the default tools/list leaves out and this credential can run; run each with cvl_call_read {name, arguments}. ' +
    'cvl_skills_list names them.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', maxLength: 100, description: 'The skill, as cvl_skills_list names it, like "finding-ux-friction".' },
      file: { type: 'string', maxLength: 200, description: 'A reference file the skill names, like "references/page-analysis.md". Default SKILL.md.' },
      section: { type: 'string', maxLength: 80, description: 'One playbook section, like "PB-ERR-YOURS". Returns only that section.' },
    },
    required: ['name'],
  },
  scopes: [],
  class: 'read',
  keepFields: ['name', 'file', 'text'],
  async run(ctx, args) {
    const read = readSkillFile(String(args.name ?? ''), typeof args.file === 'string' && args.file ? args.file : undefined, typeof args.section === 'string' && args.section ? args.section : undefined);
    if (!read.ok) throw new ToolFailure(read.message, { code: read.code });
    const { ok: _ok, ...rest } = read;
    // CVL-446 #18: one path to every tool a skill names.
    // Loud, never a silent []: a door that runs tools without loading tool-surface.ts would otherwise say "none".
    if (!unlistedReads) throw new Error('cvl_skill_read: tool-surface.ts was not loaded, so the unlisted reads are unknown.');
    return { ...rest, unlisted_reads: unlistedReads(read.text, ctx), call_unlisted_with: 'cvl_call_read' };
  },
};

export const SKILL_TOOLS: readonly McpTool[] = [listTool, readTool];

const str = { type: 'string' } as const;
const strs = { type: 'array', items: str } as const;

export const SKILL_OUTPUT_SCHEMAS: Record<string, ToolOutputSchema> = {
  [SKILLS_LIST]: {
    type: 'object',
    properties: {
      skills: {
        type: 'array',
        items: { type: 'object', properties: { name: str, description: str, references: strs }, required: ['name', 'description', 'references'] },
      },
      read_with: str,
      source: str,
    },
    required: ['skills', 'read_with', 'source'],
  },
  [SKILL_READ]: {
    type: 'object',
    properties: {
      name: str, file: str, uri: str, text: str, references: strs,
      // CVL-446 #18.
      unlisted_reads: { ...strs, description: 'Reads this text names that the default tools/list does not show and this credential can run; run each with call_unlisted_with.' },
      call_unlisted_with: str,
    },
    required: ['name', 'file', 'uri', 'text', 'references'],
  },
};

// ── Backlog 23: every skill is also an MCP prompt, by its own name ──

function skillPrompt(name: string, description: string): McpPrompt {
  return {
    name,
    title: `Skill: ${name}`,
    description,
    arguments: [{ name: 'question', description: 'What the person asked, in their words. Optional.', required: false }],
    render(_workspaceId, args) {
      const read = readSkillFile(name);
      const text = read.ok ? read.text : '';
      const refs = read.ok && read.references.length ? ` Its reference files open with ${SKILL_READ} (name "${name}", file as named).` : '';
      const question = typeof args.question === 'string' && args.question.trim() ? `\n\nThe question: ${args.question.trim()}` : '';
      return `Follow this Convertlyft skill, using the Convertlyft tools it names.${refs}${question}\n\n${text}`;
    },
  };
}

export const SKILL_PROMPTS: readonly McpPrompt[] = PUBLIC_SKILLS.map((s) => skillPrompt(s.name, s.description));

export function findSkillPrompt(name: string): McpPrompt | undefined {
  return SKILL_PROMPTS.find((p) => p.name === name);
}
