// [removed when published: a note that named a real site or a private business detail]
//
// [removed when published: a note that named a real site or a private business detail]
// READ them (tests/e2e/live/signin.spec.mjs). A seat is also the right to
// write, so one wrong click in a live run would change a customer's site. This
// is the rule every door applies after its own seat check: a WRITE by the QA
// [removed when published: a note that named a real site or a private business detail]
//
// Pure, no imports, so the bare-node SEO service, connect-server and the
// archived API share one copy. What counts as a write stays each door's own
// classification (the method on an HTTP gate, `isWriteScope` on a token).
//
// The workspace ids are the ones scripts/qa/qa-workspace.ts (production) and
// scripts/qa/explore.mjs (staging) already name.

export const QA_ACCOUNT_EMAIL = 'account-1ea7ee@example.com';
export const QA_WORKSPACE_IDS = Object.freeze([
  'dc3b6ee0-a4a9-4034-8e31-202eec7bc0bb',
  '3562979a-91d5-42df-be89-385ac18e7419',
]);
export const QA_WRITE_REFUSAL = 'the QA account may change only the Demo-site-21';

const isQaWorkspace = (workspaceId) => QA_WORKSPACE_IDS.includes(String(workspaceId ?? '').toLowerCase());

/** Why this account may not WRITE to this workspace, or null when it may. */
export function qaWriteRefusal(email, workspaceId) {
  if (typeof email !== 'string' || email.trim().toLowerCase() !== QA_ACCOUNT_EMAIL) return null;
  return isQaWorkspace(workspaceId) ? null : QA_WRITE_REFUSAL;
}

/**
 * The same rule for a credential, which carries only its creator's user id:
 * the address is read from auth.users. `db` is anything with
 * `query(sql, params) -> rows[]` (packages/db MemberStore).
 */
export async function qaCreatorWriteRefusal(db, userId, workspaceId) {
  if (isQaWorkspace(workspaceId)) return null;
  const rows = await db.query('SELECT email FROM auth.users WHERE id = $1', [userId]);
  return qaWriteRefusal(rows[0]?.email, workspaceId);
}
