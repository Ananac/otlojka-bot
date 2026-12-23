import { type Env, type Message, media, reply } from './telegram.ts'
import { publish, now } from './scheduler.ts'

async function processMessage(db: D1Database, update: number, m: Message, admin: number) {
  const item = media(m)
  const cmd = m.text?.trim() ?? ''
  let prefix = ''
  if (item) {
    const added = await db.prepare(`INSERT INTO posts(update_id,author,kind,file_id,caption)
      VALUES(?,?,?,?,?) ON CONFLICT(update_id) DO NOTHING RETURNING id`)
      .bind(update,admin,item.kind,item.file,m.caption ?? null).first()
    if (!added) return
    prefix = 'Добавлено. '
  } else if (cmd === '/clear' || cmd === '/delete' || /^\/(sent|retry) \d+$/.test(cmd)) {
    // Only the first transaction for this update can match its random nonce.
    const nonce = crypto.randomUUID()
    const fresh = "EXISTS (SELECT 1 FROM commands WHERE update_id=? AND nonce=?)"
    const record = db.prepare('INSERT OR IGNORE INTO commands VALUES(?,?)').bind(update,nonce)
    const time = now()
    if (cmd === '/clear') {
      const [action] = await db.batch([record,db.prepare(`INSERT OR REPLACE INTO confirmations
        SELECT ?,?,COALESCE((SELECT MAX(id) FROM posts),0) WHERE ${fresh}`).bind(admin,time+60,update,nonce)])
      if (!action.meta.changes) return
      return 'Для удаления ожидающих постов отправьте /delete в течение минуты.'
    }
    if (cmd === '/delete') {
      const [action,removed,confirmed] = await db.batch([record,db.prepare(`UPDATE posts SET status='cancelled'
        WHERE ${fresh} AND status='queued' AND id <=
        (SELECT through_id FROM confirmations WHERE admin=? AND expires>=?)`).bind(update,nonce,admin,time),
        db.prepare(`DELETE FROM confirmations WHERE admin=? AND expires>=? AND ${fresh}`).bind(admin,time,update,nonce)])
      if (!action.meta.changes) return
      if (!confirmed.meta.changes) return 'Сначала отправьте /clear.'
      prefix = `Удалено постов — ${removed.meta.changes}. `
    } else {
      const sent = cmd.startsWith('/sent')
      const [action,result] = await db.batch([record,db.prepare(`UPDATE posts SET status=?, sent_at=?
        WHERE id=? AND status='uncertain' AND ${fresh}`)
        .bind(sent ? 'sent' : 'queued',sent ? time : null,Number(cmd.split(' ')[1]),update,nonce)])
      if (!action.meta.changes) return
      if (!result.meta.changes) return 'Нет такой публикации для проверки.'
      prefix = sent ? 'Отмечено. Интервал отсчитывается с подтверждения. ' : 'Возвращено в очередь. '
    }
  } else if (cmd !== '/info') {
    return 'Пришлите фото, видео, GIF или документ. /info — очередь, /clear — очистка.'
  }
  const count = await db.prepare("SELECT COUNT(*) AS total FROM posts WHERE status IN ('queued','sending')").first('total')
  const pending = await db.prepare("SELECT id FROM posts WHERE status='uncertain'").first('id')
  return prefix + 'В очереди — ' + count + '.' + (pending
    ? ` Пауза. Проверьте пост №${pending} в канале. Вышел — /sent ${pending}, отсутствует — /retry ${pending}.` : '')
}

export default {
  async fetch(req: Request, env: Env) {
    if (new URL(req.url).pathname !== '/telegram' || req.method !== 'POST') return new Response(null,{status:404})
    if (!env.TELEGRAM_WEBHOOK_SECRET || req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.TELEGRAM_WEBHOOK_SECRET)
      return new Response(null,{status:403})
    const data = await req.json<{update_id:number;message?:Message}>()
    const m = data.message
    const admin = m?.from?.id
    if (admin && m?.chat.type === 'private' && admin === m.chat.id && Number.isSafeInteger(data.update_id)
        && env.TELEGRAM_ADMIN_IDS.split(',').map(Number).includes(admin)) {
      const answer = await processMessage(env.DB,data.update_id,m,admin)
      if (answer) await reply(env,admin,answer)
    }
    return new Response('OK')
  },
  async scheduled(_event: ScheduledController, env: Env) {
    await publish(env)
  }
} satisfies ExportedHandler<Env>

