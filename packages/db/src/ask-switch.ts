import { isFlagOn, type FlagDb } from './runtime-flags';

/**
 * ASK IS SWITCHED OFF (owner decision, 2026-09-28). Hidden, not deleted.
 *
 * Every server-side door to the chat reads this one switch: the connect Ask
 * routes, the feed's model draft, Telegram, MCP `cvl_ask` and REST `/api/ask`
 * (with their places in the published manifest). A deployment that sets
 * `CVL_ASK_ENABLED=1` gets them all back, together with a dashboard built with
 * `VITE_ASK=1` (apps/web/src/dashboard/internals/askSwitch.js). The shared
 * answer page reads the same variable inline, being a plain `.mjs` function.
 *
 * BEFORE SETTING IT AGAIN, CVL-737 LANDS (CVL-649 S5.2/S5.3): Ask's readers cite production's answers for cvl_kpi and
 * the other names its door forwards, and the in-process Chat this switch turns on still runs the catalogue's twins of
 * them, whose figures they no longer cite.
 */
export function askEnabled(env: Record<string, string | undefined>): boolean {
  return env.CVL_ASK_ENABLED === '1';
}

const WORKSPACE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * CVL-644 (Ask S1): the workspaces that may start a runner turn while the switch is off — `ASK_TEST_WORKSPACES`,
 * workspace IDs separated by commas. Anything that is not a whole ID is dropped, so a stray `*` opens nothing.
 */
export function askTestWorkspaces(env: Record<string, string | undefined>): string[] {
  return (env.ASK_TEST_WORKSPACES ?? '')
    .split(',')
    .map((id) => id.trim().toLowerCase())
    .filter((id) => WORKSPACE_ID_RE.test(id));
}

/** Whether this workspace may start a runner turn: the switch is on, or the workspace is on the test list. */
export function askStartAllowed(env: Record<string, string | undefined>, workspaceId: string): boolean {
  return askEnabled(env) || askTestWorkspaces(env).includes(workspaceId.toLowerCase());
}

/**
 * Owner decision 1 (rebaseline, 2026-11-01): the PER-SITE Ask switch, set in Admin › Ask & MCP. One runtime flag per
 * workspace (0453 runtime_flags, flipped through the audited POST /api/admin/flags), named like replay_signed_ws_*.
 */
export const askSiteFlag = (workspaceId: string): string => `ask_ws_${workspaceId.toLowerCase().replaceAll('-', '')}`;

/**
 * THE ONE ANSWER to "is Ask on for this site": the switch for everyone, the test list, or the site's own switch. The
 * start route refuses unless it is true, and GET /connect/ask/on reads the same function, so the pane and the start
 * can never disagree. Fails safe: an unreadable flag reads OFF (runtime-flags.ts), and an id that is not a whole
 * workspace id never reads a flag.
 */
export async function askOnFor(env: Record<string, string | undefined>, workspaceId: string, db: FlagDb): Promise<boolean> {
  if (askStartAllowed(env, workspaceId)) return true;
  if (!WORKSPACE_ID_RE.test(workspaceId.toLowerCase())) return false;
  return isFlagOn(db, askSiteFlag(workspaceId));
}

/**
 * CVL-770 S24 (design §9.2): the PER-SITE PRESS switch, default off, one runtime flag per workspace like the site's Ask
 * switch. The start route stamps `press: true` into a turn only when it is on (S3); the press route refuses
 * `press_off` when it is off (P1). Fails safe: unreadable reads OFF; an id that is not a whole workspace id reads none.
 */
export const askPressFlag = (workspaceId: string): string => `ask_press_ws_${workspaceId.toLowerCase().replaceAll('-', '')}`;
export async function askPressOnFor(workspaceId: string, db: FlagDb): Promise<boolean> {
  if (!WORKSPACE_ID_RE.test(workspaceId.toLowerCase())) return false;
  return isFlagOn(db, askPressFlag(workspaceId));
}

/**
 * CVL-874 PR 2 (owner "Go A", Q48b; CVL-653 AC2): the PER-SITE BACKUP switch, default off, one runtime flag per workspace
 * like the press switch. The start route reads it as the turn is queued and stamps `backup: true` into the first step's
 * input (the worker's role, cvl_ask_worker, cannot read runtime_flags); the loop then runs every model call on its lane's
 * backup (ask-lanes.ts laneModel). No global switch. Fails safe: unreadable reads OFF; a non-workspace id reads none.
 */
export const askBackupFlag = (workspaceId: string): string => `ask_backup_ws_${workspaceId.toLowerCase().replaceAll('-', '')}`;
export async function askBackupOnFor(workspaceId: string, db: FlagDb): Promise<boolean> {
  if (!WORKSPACE_ID_RE.test(workspaceId.toLowerCase())) return false;
  return isFlagOn(db, askBackupFlag(workspaceId));
}

/** The refusal every switched-off door answers with, in the guide lane's shape. */
export const ASK_OFF = { error: 'ask_off' } as const;
