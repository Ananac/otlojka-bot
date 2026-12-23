import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import worker from '../src/index.ts'
import { publish, now } from '../src/scheduler.ts'

let db,env,sends,replies,result
beforeEach(() => {
  db = new DatabaseSync(':memory:')
  db.exec(readFileSync('migrations/0001_queue.sql','utf8'))
  env = {
    TELEGRAM_WEBHOOK_SECRET:'secret', TELEGRAM_ADMIN_IDS:'1, 2', TELEGRAM_CHANNEL_ID:'-1',
    DB: {
      prepare(sql) {
        const stmt=db.prepare(sql)
        let params=[]
        return {
          bind(...p){ params=p; return this },
          async first(key){ const row=stmt.get(...params); return (key ? row?.[key] : row) ?? null },
          run(){ return {meta:stmt.run(...params)} }
        }
      },
      batch: list => list.map(s=>s.run())
    }
  }
  sends=[]; replies=[]; result=null
  globalThis.fetch = async (url,{body}) => {
    const payload=JSON.parse(body)
    if (url.endsWith('/sendMessage')) replies.push(payload.text)
    else {
      sends.push(payload)
      if (result==='timeout') throw Error()
      if (result) return Response.json(result)
    }
    return Response.json({ok:true,result:{date:now(),message_id:123}})
  }
})

function send(update_id,content, id=1, secret='secret') {
  return worker.fetch(new Request('https://example.org/telegram',{
    method:'POST', headers:{'X-Telegram-Bot-Api-Secret-Token':secret},
    body:JSON.stringify({update_id,message:{from:{id},chat:{id,type:'private'},...content}})
  }),env)
}
const photo={photo:[{file_id:'small',width:1,height:1},{file_id:'big',width:2,height:2}],caption:'Привет'}
const status=()=>db.prepare('SELECT status FROM posts ORDER BY id').all().map(r=>r.status)

test('webhook authentication, admin allowlist and update deduplication',async()=>{
  assert.equal((await send(1,photo,1,'bad')).status,403)
  await send(2,photo,3)
  await send(3,photo)
  await send(3,photo)
  assert.deepEqual(status(),['queued'])
  assert.equal(replies.length,1)
})

test('FIFO, overlapping cron, captions, animation before document and two hour minimum',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1800000000000})
  await send(1,photo)
  await send(2,{animation:{file_id:'gif'},document:{file_id:'doc'}},2)
  await Promise.all([publish(env),publish(env)])
  assert.deepEqual(sends,[{chat_id:'-1',photo:'big',caption:'Привет'}])
  t.mock.timers.tick(7199000)
  await publish(env)
  assert.equal(sends.length,1)
  t.mock.timers.tick(1000)
  await publish(env)
  assert.equal(sends[1].animation,'gif')
})

test('clear confirmation scoped to author and existing posts, safe replay',async()=>{
  await send(1,photo)
  await send(2,{text:'/clear'})
  await send(3,{text:'/delete'},2)
  await send(4,photo)
  await send(5,{text:'/delete'})
  await send(6,{text:'/clear'})
  await send(5,{text:'/delete'})
  assert.deepEqual(status(),['cancelled','queued'])
  await send(7,{text:'/delete'})
  assert.deepEqual(status(),['cancelled','cancelled'])
})

test('unknown delivery blocks until explicit confirmation',async()=>{
  await send(1,photo)
  await send(2,photo)
  result='timeout'
  await publish(env)
  await publish(env)
  assert.deepEqual(status(),['uncertain','queued'])
  await send(3,{text:'/sent 1'})
  await publish(env)
  assert.deepEqual(status(),['sent','queued'])
  assert.equal(sends.length,1)
})

test('429 retry_after and invalid media quarantine',async()=>{
  await send(1,photo)
  result={ok:false,error_code:429,parameters:{retry_after:600}}
  await publish(env)
  assert.ok(db.prepare('SELECT available_at FROM posts').get().available_at>=now()+599)
  await publish(env)
  assert.equal(sends.length,1)
  result={ok:false,error_code:400}
  for(let i=0;i<3;i++){
    db.exec('UPDATE posts SET available_at=0')
    await publish(env)
  }
  assert.deepEqual(status(),['failed'])
})

test('expired confirmation leaves queue unchanged',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1800000000000})
  await send(1,photo)
  await send(2,{text:'/clear'})
  t.mock.timers.tick(61000)
  await send(3,{text:'/delete'})
  assert.deepEqual(status(),['queued'])
})

test('interrupted delivery requires review before retry',async()=>{
  await send(1,{video:{file_id:'video'}})
  db.exec("UPDATE posts SET status='sending', claimed_at=0")
  await publish(env)
  assert.deepEqual(status(),['uncertain'])
  await send(2,{text:'/info'})
  assert.match(replies.at(-1), /retry 1/)
  await send(3,{text:'/retry 1'})
  await publish(env)
  assert.equal(sends[0].video,'video')
  assert.deepEqual(status(),['sent'])
})
