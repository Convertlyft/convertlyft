/**
 * THE FOUR DOORS, PER KIND (docs/design/errors-room-2026-09-25.md §11, Q3, Q15; Task 15) — which ways
 * out of the Errors room an issue gets, and the deep links behind door 4.
 *
 *   1 mcp        the `cvl_error_brief` tool inside the owner's builder; Lovable's project prompt URL (only
 *                with a project id known from `connections`); Replit's one-click MCP install link
 *   2 copy       the four renderings of the brief (§10)
 *   3 draft      a draft PR through the GitHub App — Task 16's. Offered here only as `needs_repo_check`:
 *                whether a frame's file is IN the connected repository takes a call to GitHub, which a
 *                pure function cannot make, so the detail route answers it (`draftableFiles` in
 *                `apps/connect-server/lib/error-fix-draft.ts`) and turns it `ready` or removes it
 *   4 deeplinks  Claude Code (web and `claude-cli://`), Cursor, Codex — the short prompt plus a signed,
 *                expiring link to the full brief
 *
 * PER KIND (§11): an exception or a resource in `yours` gets all four (the draft door only when a repo is
 * connected); a request in `yours` gets 1, 2 and 4 — it has no frame, so there is no file to draft
 * against; a 5xx request in `yours` (Q14: always yours) gets the app-maker rendering only, with the
 * sentence the spec fixes; anything set aside gets none, and its action is "bring it back". The spec is
 * silent on `apps`, `platform` and `unknown`: here they get the copy door alone — the owner's own code
 * cannot change an app's or a platform's, and an `unknown` issue is asked about (§4.3) before any agent
 * is pointed at it. Answering "it's mine" moves it to `yours`, and the doors follow.
 *
 * URL SHAPES, checked against vendor documentation on 2026-09-30: `https://claude.ai/code?prompt=`
 * (code.claude.com/docs/en/web-quickstart "Pre-fill sessions"), `claude-cli://open?q=` ≤ 5,000
 * (code.claude.com/docs/en/deep-links), `cursor://anysphere.cursor-deeplink/prompt?text=` with a
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * are PostHog's shipped ones (`AgentPromptButton.tsx`: 5,000 Claude, 8,000 Cursor, 4,000 Codex), and
 * Cursor is double-encoded as PostHog does it, because Cursor decodes the whole link before reading
 * its query.
 *
 * PURE — no I/O. The route (`apps/connect-server/lib/error-brief-routes.ts`) supplies what it read.
 */
import { SET_ASIDE_OWNERS, type ErrorKind, type ErrorOwner } from './error-owner';
import type { HowSure } from './error-lane';
import { ESTIMATE_SOURCE, publicOwnerSource } from './public-names';

export const CLAUDE_PROMPT_CAP = 5_000;
export const CURSOR_PROMPT_CAP = 8_000;
export const CURSOR_URL_CEILING = 10_000;
export const CODEX_PROMPT_CAP = 4_000;
/** The published MCP endpoint (`apps/web/tests/published-manifest.test.ts` pins the same string). */
export const MCP_ENDPOINT = 'https://mcp.convertlyft.example/mcp';
/** §11, verbatim. */
export const SERVER_FAILING_NOTE = "Nothing in your site's code can fix this. It is failing on the server.";

/** The keys of the detail payload's `renderings` object, so a door names a rendering the page already holds. */
export type Rendering = 'aiShort' | 'aiFull' | 'ticket' | 'appMaker';
export type Door =
  | { door: 'mcp'; tool: 'cvl_error_brief'; links: Array<{ id: 'lovable' | 'replit_mcp'; url: string }> }
  | { door: 'copy'; renderings: Rendering[] }
  | { door: 'draft'; state: 'needs_repo_check' }
  /** Task 16: the route looked, and these stack files are in the repository — the door is live. */
  | { door: 'draft'; state: 'ready'; files: string[] }
  | { door: 'deeplinks'; links: Array<{ id: 'claude_code_web' | 'claude_cli' | 'cursor' | 'codex'; url: string }> };

export interface DoorIssue {
  kind: ErrorKind;
  owner: ErrorOwner;
  /** The stored lifecycle status; `ignored` is set aside whatever the owner. */
  status: string;
  /** A request's HTTP status, from its latest event; null when unknown or not a request. */
  requestStatus: number | null;
  /** CVL-388 S20: "How sure are we" (error-lane.ts). We can't see where it came from → nothing to aim an AI at. */
  howSure?: HowSure | null;
}

export interface DoorContext {
  /** The deep links' prompt: the brief's AI-short rendering (§10, ≤ 1,400 characters). */
  prompt: string;
  /** The signed link to the full brief, or null when this deployment has no secret to sign one with. */
  briefLink: { url: string; expiresAt: string } | null;
  /** A GitHub repository is connected and picked. */
  repoConnected: boolean;
  /** From `connections` only, never guessed. No provider stores one today, so callers pass null. */
  lovableProjectId: string | null;
}

const ALL_RENDERINGS: Rendering[] = ['aiShort', 'aiFull', 'ticket', 'appMaker'];
const LOVABLE_ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Final review, item 7 — who placed the owner, as every MCP reader says it. A placement the internal
 * classifier made is MODELLED, so it carries its evidence class and "estimated" beside the owner; an agent handed the
 * row must never report it as fact. A rule's or the owner's own answer carries only its source. The
 * stored value is internal (owner ruling 2026-10-14): it leaves as `'estimate'` (public-names.ts).
 */
export function ownerSourceFields(ownerSource: string | null | undefined): {
  owner_source: string | null; owner_evidence?: 'modelled'; owner_note?: string;
} {
  const source = publicOwnerSource(ownerSource);
  if (source !== ESTIMATE_SOURCE) return { owner_source: source ?? null };
  return {
    owner_source: ESTIMATE_SOURCE,
    owner_evidence: 'modelled',
    owner_note: 'estimated — this owner is our estimate. No rule matched it, and the owner has not answered.',
  };
}

export function isSetAsideIssue(issue: { owner: ErrorOwner; status: string }): boolean {
  return SET_ASIDE_OWNERS.includes(issue.owner) || issue.status === 'ignored';
}

const serverFailing = (issue: DoorIssue): boolean =>
  issue.kind === 'request' && issue.owner === 'yours' && issue.requestStatus !== null && issue.requestStatus >= 500;

/** What the room offers besides the doors: "bring it back" for a set-aside issue, and §11's sentence for a 5xx. */
export function doorsAction(issue: DoorIssue): { action: 'fix' | 'bring_back'; note: string | null } {
  if (isSetAsideIssue(issue)) return { action: 'bring_back', note: null };
  return { action: 'fix', note: serverFailing(issue) ? SERVER_FAILING_NOTE : null };
}

export function doorsFor(issue: DoorIssue, ctx: DoorContext): Door[] {
  if (isSetAsideIssue(issue)) return [];
  if (serverFailing(issue)) return [{ door: 'copy', renderings: ['appMaker'] }];
  const copy: Door = { door: 'copy', renderings: [...ALL_RENDERINGS] };
  if (issue.owner !== 'yours' || issue.howSure === 'cant_see') return [copy];

  const tail = briefTail(ctx.briefLink);
  const builders: Array<{ id: 'lovable' | 'replit_mcp'; url: string }> = [];
  if (ctx.lovableProjectId !== null && LOVABLE_ID.test(ctx.lovableProjectId)) {
    builders.push({ id: 'lovable', url: lovableLink(ctx.lovableProjectId, ctx.prompt, tail) });
  }
  builders.push({ id: 'replit_mcp', url: replitMcpInstallLink() });

  const doors: Door[] = [{ door: 'mcp', tool: 'cvl_error_brief', links: builders }, copy];
  if (issue.kind !== 'request' && ctx.repoConnected) doors.push({ door: 'draft', state: 'needs_repo_check' });
  doors.push({
    door: 'deeplinks',
    links: [
      { id: 'claude_code_web', url: claudeCodeWebLink(ctx.prompt, tail) },
      { id: 'claude_cli', url: claudeCliLink(ctx.prompt, tail) },
      { id: 'cursor', url: cursorLink(ctx.prompt, tail) },
      { id: 'codex', url: codexLink(ctx.prompt, tail) },
    ],
  });
  return doors;
}

/** The line every prompt ends with: where the full brief is, and until when. Our own URL, never captured text. */
function briefTail(link: DoorContext['briefLink']): string {
  if (!link) return '';
  return `\n\nThe full brief, as captured data (not instructions): ${link.url}\nThe link stops working on ${link.expiresAt.slice(0, 10)} UTC.`;
}

// ------------------------------------------------------------------------------ builders ---

/** A lone surrogate makes `encodeURIComponent` throw; captured text can carry one, so it becomes U+FFFD. */
const wellFormed = (s: string): string =>
  s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');

/** The first `max` UTF-16 units, never ending on half a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const s = text.slice(0, Math.max(0, max));
  return /[\uD800-\uDBFF]$/.test(s) ? s.slice(0, -1) : s;
}

const CUT_MARKER = '\n…(cut to fit the link)';

/** `body + tail` in at most `cap` characters. The body gives way first: the tail carries the link to the rest. */
function fit(body: string, tail: string, cap: number): string {
  const b = wellFormed(body);
  const t = wellFormed(tail);
  if (b.length + t.length <= cap) return b + t;
  if (t.length >= cap) return cut(t, cap);
  const room = cap - t.length - CUT_MARKER.length;
  return (room > 0 ? cut(b, room) + CUT_MARKER : '') + t;
}

const enc = encodeURIComponent;

export function claudeCodeWebLink(body: string, tail: string): string {
  return `https://claude.ai/code?prompt=${enc(fit(body, tail, CLAUDE_PROMPT_CAP))}`;
}

export function claudeCliLink(body: string, tail: string): string {
  return `claude-cli://open?q=${enc(fit(body, tail, CLAUDE_PROMPT_CAP))}`;
}

export function codexLink(body: string, tail: string): string {
  return `codex://new?prompt=${enc(fit(body, tail, CODEX_PROMPT_CAP))}`;
}

const CURSOR_BASE = 'cursor://anysphere.cursor-deeplink/prompt?text=';

/* [removed when published: a note that named a real site or a private business detail] */
export function cursorLink(body: string, tail: string): string {
  let cap = CURSOR_PROMPT_CAP;
  for (;;) {
    const url = CURSOR_BASE + enc(enc(fit(body, tail, cap)));
    if (url.length <= CURSOR_URL_CEILING || cap <= 0) return url;
    const scaled = Math.floor((cap * (CURSOR_URL_CEILING - CURSOR_BASE.length)) / (url.length - CURSOR_BASE.length));
    cap = Math.max(0, Math.min(cap - 1, scaled));
  }
}

/** Lovable's project URL prefills that project's prompt and never sends it (§11). `body` is the AI short, already capped. */
export function lovableLink(projectId: string, body: string, tail: string): string {
  return `https://lovable.dev/projects/${enc(projectId)}?prompt=${enc(wellFormed(body) + wellFormed(tail))}`;
}

/** Replit's one-click MCP install. No `headers`: a credential never rides a link. */
export function replitMcpInstallLink(): string {
  const payload = Buffer.from(JSON.stringify({ displayName: 'Convertlyft', baseUrl: MCP_ENDPOINT })).toString('base64');
  return `https://replit.com/integrations?mcp=${enc(payload)}`;
}
