/**
 * ONE WORKSPACE'S MESSAGE, TO THAT WORKSPACE'S OWN TELEGRAM CHATS — never to a
 * fixed chat.
 *
 * Incident 2026-10-16: the watch sweep (and the Ask proposal notifier) sent to
 * `CVL_TELEGRAM_CHAT_ID`, one chat for the whole platform, through the
 * customer-facing bot. That chat was linked to one workspace, so it read the
 * alerts of six. A chat is linked to a workspace in `telegram_links` (0124) by
 * a seat of that workspace; that row is the only thing that may say where a
 * workspace's message goes.
 *
 * Best-effort like every Telegram send here: true when at least one linked
 * chat accepted the message, false otherwise (no token, no linked chat, or the
 * Bot API refused). Never throws.
 */
type Queryable = { query<T>(sql: string, params?: unknown[]): Promise<T[]> };

export async function sendToWorkspaceChats(
  db: Queryable,
  workspaceId: string,
  text: string,
  opts: { token: string | undefined; fetchImpl?: typeof fetch },
): Promise<boolean> {
  const token = opts.token?.trim();
  if (!token) return false;
  const fetchImpl = opts.fetchImpl ?? fetch;
  let chats: { chat_id: string }[];
  try {
    chats = await db.query<{ chat_id: string }>(
      'select chat_id::text from telegram_links where workspace_id = $1',
      [workspaceId],
    );
  } catch (cause) {
    console.error(`workspace-telegram: chat lookup failed: ${(cause as Error).message}`);
    return false;
  }
  let delivered = false;
  for (const { chat_id } of chats) {
    try {
      const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: Number(chat_id), text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) delivered = true;
      else console.error(`workspace-telegram: sendMessage answered ${res.status}`);
    } catch (cause) {
      console.error(`workspace-telegram: ${(cause as Error).message}`);
    }
  }
  return delivered;
}
