import { api, reply, type Env } from './telegram.ts'

interface Post {
  id: number
  kind: string
  file_id: string
  caption: string | null
  author: number
  attempts: number
  error_code: number | null
}

export const interval = 7200
export const now = () => Math.floor(Date.now() / 1000)

export async function publish(env: Env) {
  const db = env.DB
  const time = now()
  // A previous invocation could have stopped after sending but before recording success.
  const stale = await db.prepare(`UPDATE posts SET status='uncertain'
    WHERE status='sending' AND claimed_at < ? RETURNING id,author`)
    .bind(time - 300).first<Post>()
  if (stale) await reply(env, stale.author, warning(stale.id))

  // Claim the head and verify the channel-wide cooldown in the same SQL statement.
  const post = await db.prepare(`UPDATE posts
    SET status='sending', claimed_at=?1, attempts=attempts+1
    WHERE id=(SELECT id FROM posts WHERE status='queued' ORDER BY id LIMIT 1)
    AND available_at<=?1
    AND NOT EXISTS (SELECT 1 FROM posts WHERE status IN ('sending','uncertain'))
    AND NOT EXISTS (SELECT 1 FROM posts WHERE sent_at > ?2)
    RETURNING *`).bind(time,time-interval).first<Post>()
  if (!post) return

  const method = 'send' + post.kind[0].toUpperCase() + post.kind.slice(1)
  let response
  try {
    response = await api(env, method, {
      chat_id: env.TELEGRAM_CHANNEL_ID,
      [post.kind]: post.file_id,
      caption: post.caption ?? undefined
    })
  } catch {
    await db.prepare("UPDATE posts SET status='uncertain' WHERE id=? AND status='sending'")
      .bind(post.id).run()
    await reply(env, post.author, warning(post.id))
    return
  }
  if (response.ok) {
    await db.prepare(`UPDATE posts SET status='sent', sent_at=?, channel_message_id=?, error_code=NULL
      WHERE id=? AND status='sending'`)
      .bind(response.result.date,response.result.message_id,post.id).run()
    return
  }
  const code = response.error_code
  const attempts = post.error_code === code ? post.attempts : 1
  const failed = code === 400 && attempts >= 3
  const delay = Math.max(response.parameters?.retry_after ?? 0, Math.min(3600,60*2**Math.min(attempts-1,6)))
  await db.prepare(`UPDATE posts SET status=?, available_at=?, error_code=?, attempts=? WHERE id=? AND status='sending'`)
    .bind(failed ? 'failed' : 'queued', now()+delay, code, attempts, post.id).run()
  if (failed || attempts === 1) {
    await reply(env, post.author, `Пост №${post.id}. Ошибка Telegram ${code}. ` +
      (failed ? 'Пропускаю после трёх попыток.' : 'Повторю позже.'))
  }
}

function warning(id: number) {
  return `Публикация №${id} под вопросом. Очередь приостановлена. Проверьте канал. Если пост вышел, отправьте /sent ${id}. Если нет, отправьте /retry ${id}.`
}

