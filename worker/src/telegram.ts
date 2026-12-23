export interface Env {
  DB: D1Database
  TELEGRAM_BOT_TOKEN: string
  TELEGRAM_WEBHOOK_SECRET: string
  TELEGRAM_CHANNEL_ID: string
  TELEGRAM_ADMIN_IDS: string
}

interface FileInfo { file_id: string; width?: number; height?: number }
export interface Message {
  from?: { id: number }
  chat: { id: number; type: string }
  text?: string
  caption?: string
  photo?: FileInfo[]
  video?: FileInfo
  animation?: FileInfo
  document?: FileInfo
}

export function media(m: Message) {
  const area = (p: FileInfo) => (p.width ?? 0) * (p.height ?? 0)
  if (m.photo?.length) {
    const best = m.photo.reduce((a,b) => area(a) > area(b) ? a : b)
    return { kind: 'photo', file: best.file_id }
  }
  for (const kind of ['video','animation','document'] as const) {
    if (m[kind]) return { kind, file: m[kind].file_id }
  }
}

type Result = { ok: true; result: { date: number; message_id: number } }
  | { ok: false; error_code: number; parameters?: { retry_after?: number } }

export async function api(env: Env, method: string, body: object): Promise<Result> {
  const res = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  })
  const data = await res.json<Result>()
  if (data.ok === true && data.result?.message_id && data.result.date) return data
  if (data.ok === false && data.error_code >= 400 && data.error_code < 500) return data
  throw new Error('Unknown Telegram delivery status')
}

export async function reply(env: Env, chat_id: number, text: string) {
  try {
    if ((await api(env, 'sendMessage', { chat_id, text })).ok) return
  } catch { /* Never expose request URLs containing the bot token. */ }
  console.warn('Telegram notification failed')
}
