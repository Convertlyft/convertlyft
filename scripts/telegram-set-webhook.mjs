#!/usr/bin/env node
// Binds the CVL Telegram bot's webhook to a deployment, once, by hand.
//
//   node scripts/telegram-set-webhook.mjs https://<host>            # bind
//   node scripts/telegram-set-webhook.mjs --info                    # read back
//   node scripts/telegram-set-webhook.mjs --delete                  # unbind
//
// Reads CVL_TELEGRAM_BOT_TOKEN and CVL_TELEGRAM_WEBHOOK_SECRET from the
// credentials file (process.env wins). The webhook path is fixed:
// /connect/telegram/webhook — the connect service authenticates every
// delivery by the secret_token header this call registers. allowed_updates
// is pinned to messages only: the bot has no buttons yet, and an update
// class nobody handles is attack surface, not headroom.
import { readFileSync } from 'node:fs';

const CRED_FILE = 'C:/Users/you/.ai_credentials.env';

function creds() {
  let file = {};
  try {
    file = Object.fromEntries(
      readFileSync(CRED_FILE, 'utf8')
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/))
        .filter(Boolean)
        .map((m) => [m[1], m[2].trim()]),
    );
  } catch {
    // env-only is fine
  }
  return { ...file, ...process.env };
}

const env = creds();
const token = env.CVL_TELEGRAM_BOT_TOKEN;
const secret = env.CVL_TELEGRAM_WEBHOOK_SECRET;
if (!token) {
  console.error('CVL_TELEGRAM_BOT_TOKEN is not set. Mint the bot with @BotFather and store the token by that name.');
  process.exit(1);
}

const arg = process.argv[2];
const api = (method) => `https://api.telegram.org/bot${token}/${method}`;

async function call(method, body) {
  const res = await fetch(api(method), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const parsed = await res.json();
  console.log(method, res.status, JSON.stringify(parsed, null, 2));
  return parsed;
}

if (arg === '--info') {
  await call('getWebhookInfo');
} else if (arg === '--delete') {
  await call('deleteWebhook', { drop_pending_updates: true });
} else if (arg && arg.startsWith('https://')) {
  if (!secret) {
    console.error('CVL_TELEGRAM_WEBHOOK_SECRET is not set — refusing to bind an unauthenticated webhook.');
    process.exit(1);
  }
  await call('setWebhook', {
    url: `${arg.replace(/\/$/, '')}/connect/telegram/webhook`,
    secret_token: secret,
    allowed_updates: ['message'],
    drop_pending_updates: true,
  });
  await call('getMe');
  console.log('Store the bot username (from getMe) as CVL_TELEGRAM_BOT_USERNAME so Settings can render the t.me link.');
} else {
  console.error('usage: telegram-set-webhook.mjs <https://host> | --info | --delete');
  process.exit(1);
}
