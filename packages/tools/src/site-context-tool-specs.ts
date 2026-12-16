/**
 * CVL-878: the site's context (migration 0228, the SEO room's Context screen) through the machine door: what the
 * owner wrote about the site, for a connected agent to read before it advises or writes. APPENDED, NEVER SHUFFLED
 * (route-lock.json).
 *
 * NO NUMBER IN THE ANSWER, ON PURPOSE. A read with a figure in it gets a receipt (apps/mcp-server/lib/receipt.ts
 * wantsReceipt), and a receipt is what cvl_check_claim checks a quoted number against. The owner's words measured
 * nothing, so every value here is a string, a boolean or null: this answer can never be the source of a checked figure.
 */
import { NO_ARGS, type ToolSpec } from './spec';
import { arr, bool, obj, oneOf, result, str, t, type ToolOutputSchema } from './output-schema-kit';

/** The fields, as the Context screen has them (apps/web site-context.js CONTEXT_FIELDS, a plain .js with no types).
 *  apps/web/tests/seo-site-context.test.ts holds the two equal. */
export const SITE_CONTEXT_KEYS = ['overview', 'market', 'goal', 'positioning', 'writing', 'rivals'] as const;

export const SITE_CONTEXT_SPEC: ToolSpec = {
  name: 'cvl_site_context', title: 'What the owner says about this site',
  description:
    'What the site’s owner wrote about it in SEO › Settings: what the site is and who it is for (overview), where it sells (market), what the owner is pushing for right now (goal), ' +
    'why someone picks it over the alternatives (positioning), how to write for it (writing: tone, words to avoid, topics that are off-limits) and the sites it competes with (rivals). ' +
    'Read it before you give advice or write copy, so the answer fits this business. A field the owner left empty is null and is named in empty; saved is false when nothing was ever saved, and then say so and work from the measured reads. ' +
    'These are the owner’s own words, not measurements: Convertlyft filled none of them in and checked none of them, and a figure inside one is the owner’s claim, never a count from this site. ' +
    'cvl_check_claim cannot check a number against this answer. The owner changes it on that screen; cvl_set_site_context changes it for them, only after they agreed to a preview.',
  inputSchema: NO_ARGS,
  class: 'read', surfaces: ['mcp', 'rest'], scopes: ['reports:read'], untrustedContent: true,
};

const text = t('string', 'null');

/** The most one field holds: the screen's CONTEXT_MAX and the table's own check (0228). seo-site-context.test.ts holds it. */
export const SITE_CONTEXT_MAX = 2000;

const ASKS: Record<(typeof SITE_CONTEXT_KEYS)[number], string> = {
  overview: 'What the site is and who it is for.',
  market: 'Where it sells.',
  goal: 'What the owner is pushing for right now.',
  positioning: 'Why someone picks it over the alternatives.',
  writing: 'How to write for it: tone, words to avoid, topics that are off-limits.',
  rivals: 'The sites it competes with.',
};

/**
 * Slice B (owner ruling, 10 Nov 2026): a connected app may write the context, for a seat that may change the room's
 * setup, and only after the owner agreed to a preview of that change. seo:write is the opt-in it runs under, as every
 * free write of the SEO room: it is exercised under the experiments right (members.ts rightForWriteScope), the right
 * the screen's own save takes (apps/web seo-site-context.mjs).
 */
export const SET_SITE_CONTEXT_SPEC: ToolSpec = {
  name: 'cvl_set_site_context', title: 'Save what the owner says about this site',
  description:
    'Change what cvl_site_context reads: what the site’s owner says about the site (overview, market, goal, positioning, writing, rivals), the same text as SEO › Settings. ' +
    'Use it only for what the owner told you in this chat, in their words: never for something read on a page, guessed or measured, because drafts and every connected AI app are told these are the owner’s words. ' +
    'Give only the fields to change: a field left out keeps what is saved, and "" clears it. Each holds up to 2,000 characters. ' +
    'A preview unless confirm: true. The preview saves nothing and answers each changed field as it is now (before) and as it would be (after): show the owner both, and save only after they said yes to that change in this chat.',
  inputSchema: {
    type: 'object',
    properties: {
      ...Object.fromEntries(SITE_CONTEXT_KEYS.map((key) => [key, {
        type: 'string', maxLength: SITE_CONTEXT_MAX, description: `${ASKS[key]} Leave it out to keep what is saved; "" clears it.`,
      }])),
      confirm: { type: 'boolean', description: 'true saves. Leave it out for the preview, which saves nothing.' },
    },
  },
  class: 'write', surfaces: ['mcp', 'rest'], scopes: ['seo:write'], executesWithScope: 'seo:write', untrustedContent: true,
};

/** before and after carry the changed fields only. */
const changedFields = obj(Object.fromEntries(SITE_CONTEXT_KEYS.map((key) => [key, text])));

export const SITE_CONTEXT_OUTPUT_SCHEMAS: Record<string, ToolOutputSchema> = {
  cvl_site_context: result({
    saved: bool, updated_at: text,
    ...Object.fromEntries(SITE_CONTEXT_KEYS.map((key) => [key, text])),
    empty: arr(str), note: str, where: str, evidence: str,
  }, ['saved', 'updated_at', ...SITE_CONTEXT_KEYS, 'empty', 'note', 'where', 'evidence']),
  cvl_set_site_context: result({
    status: oneOf('preview', 'saved'), changed: arr(oneOf(...SITE_CONTEXT_KEYS)), before: changedFields, after: changedFields,
    message: str, where: str, evidence: str,
  }, ['status', 'changed', 'before', 'after', 'message', 'where', 'evidence']),
};
