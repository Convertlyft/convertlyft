/**
 * TELEGRAM, WHEN THE AGENT PROPOSES — the owner learns on their phone.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * raw Bot API over fetch, no library — a library adds nothing for one
 * endpoint. This is the NOTIFY half only: the message carries the same fixed
 * card copy the in-app approval card shows, and a link back to the chat where
 * the owner presses Approve. Phone-side approve/reject buttons are the next
 * slice — they need a proposals table, a webhook receiver and a server-side
 * apply path (Maxim's loop A, mapped 2026-08-26); a spend button should not
 * exist anywhere a stored row and an atomic claim do not.
 *
 * FIRE-AND-FORGET BY CONTRACT. A turn must never fail, slow, or bill
 * differently because Telegram was down; every failure here is swallowed
 * after one console line. Absent credentials = feature off, silently.
 *
 * Credentials, by NAME (set in the credentials file or env):
 *   CVL_TELEGRAM_BOT_TOKEN — the bot, minted via BotFather
 *
 * WHERE IT GOES: only the chats linked to THIS workspace (`telegram_links`).
 * It used to go to one fixed CVL_TELEGRAM_CHAT_ID for every workspace
 * (incident 2026-10-16), which put one workspace's proposals in another's chat.
 */
import type { AskRouteDeps } from './ask-routes.ts';
import { sendToWorkspaceChats } from '../../../packages/db/src/workspace-telegram.ts';

const APP_ASK_URL = 'https://convertlyft.example/app/#/ask';

export interface ProposalNotice {
  ws: string;
  proposals: ReadonlyArray<Record<string, unknown>>;
}

function card(p: Record<string, unknown>): string {
  const title = typeof p.title === 'string' ? p.title : String(p.action ?? 'proposal');
  const line = typeof p.line === 'string' ? p.line : '';
  const seed = typeof p.seed === 'string' ? `\nSeed: "${p.seed}"` : '';
  const name = typeof p.name === 'string' ? `\nName: "${p.name}"` : '';
  return `PROPOSED — ${title}${name}${seed}\n${line}`;
}

export async function notifyProposals(
  deps: Pick<AskRouteDeps, 'env' | 'fetchImpl' | 'store'>,
  notice: ProposalNotice,
): Promise<void> {
  if (notice.proposals.length === 0) return;
  const text = [
    'Convertlyft — the agent proposed:',
    '',
    ...notice.proposals.map(card),
    '',
    `Review and approve in the chat: ${APP_ASK_URL}?ws=${notice.ws}`,
  ].join('\n');
  await sendToWorkspaceChats(deps.store, notice.ws, text, { token: deps.env.CVL_TELEGRAM_BOT_TOKEN, fetchImpl: deps.fetchImpl });
}
