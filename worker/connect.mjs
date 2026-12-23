import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { execFileSync } from 'node:child_process'

const url = 'https://otlojka-bot.6ananas9.workers.dev/telegram'
const {
  TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret,
  TELEGRAM_CHANNEL_ID: channel, TELEGRAM_ADMIN_IDS: admins
} = parseEnv(readFileSync('.dev.vars','utf8'))

function fail(reason) {
  console.error(reason)
  process.exit(1)
}

if (!/^\d+:[\w-]{30,}$/.test(token ?? '')) fail('Заполните TELEGRAM_BOT_TOKEN в .dev.vars')
if (!/^[\w-]{32,256}$/.test(secret ?? '') || !/^-100\d+$/.test(channel ?? '') ||
    !/^\d+(,\s*\d+)*$/.test(admins ?? '')) fail('Проверьте секрет webhook, канал и администраторов.')

async function call(method, params = {}) {
  try {
    const response = await fetch('https://api.telegram.org/bot'+token+'/'+method,{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify(params),signal:AbortSignal.timeout(15000)
    })
    const body = await response.json()
    if (!body.ok) fail(method + ' отклонён Telegram, код ' + response.status)
    return body.result
  } catch {
    fail('Сбой сети при вызове ' + method)
  }
}

const bot = await call('getMe')
const member = await call('getChatMember',{chat_id:channel,user_id:bot.id})
if (!member.can_post_messages) fail('Дайте боту право публиковать сообщения в канале.')
const info = await call('getWebhookInfo')
if (info.url && info.url !== url) fail('У бота уже настроен другой webhook. Сначала проверьте его.')
console.log('Права бота @' + bot.username + ' проверены. Ожидающих обновлений — ' + info.pending_update_count)
if (process.argv.includes('--check')) process.exit(0)

execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','secret','bulk'],{
  input:JSON.stringify({
    TELEGRAM_BOT_TOKEN:token, TELEGRAM_WEBHOOK_SECRET:secret,
    TELEGRAM_CHANNEL_ID:channel, TELEGRAM_ADMIN_IDS:admins
  }), stdio:['pipe','inherit','inherit']
})
// Empty update exercises webhook authentication without creating a post.
for (let i=0;i<10;i++) {
  const test = await fetch(url,{method:'POST',headers:{
    'content-type':'application/json','X-Telegram-Bot-Api-Secret-Token':secret
  },body:'{}',redirect:'error'})
  if (test.ok && await test.text()==='OK') break
  if (i===9) fail('Worker не принял проверочный запрос.')
  await new Promise(resolve=>setTimeout(resolve,2000))
}
await call('setWebhook',{url,secret_token:secret,allowed_updates:['message'],max_connections:1})
const active = await call('getWebhookInfo')
if (active.url!==url) fail('Не удалось подтвердить webhook.')
console.log('Webhook подключён. Ожидающих обновлений — ' + active.pending_update_count)
