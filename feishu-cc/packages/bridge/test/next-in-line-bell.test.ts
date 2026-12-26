// When the phone rings for 叫号机 (spec §12.3), on the real core and the fake Feishu (test/next-in-line-world.ts): once for
// a time away in which a session waits that nothing else tells of, and never at the computer. And how it is told whether
// the person is there (src/plugins/next-in-line/presence.ts).

import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { IOREG, presence } from '../src/plugins/next-in-line/presence.ts'
import { TICK_MS } from '../src/plugins/next-in-line/queue.ts'
import { STOPPED_MS } from '../src/plugins/next-in-line/stops.ts'
import { askPath } from '@feishu-cc/mod/protocol'
import { QUESTIONS, quiet, USER } from './chat-world.ts'
import { fakeService } from './fake-feishu-service.ts'
import { person } from './fixtures/presence.ts'
import { logLines, scratch, until } from './helpers.ts'
import {
  AWAY_MS,
  clockText,
  dedupes,
  entry,
  losesAnswer,
  MINUTE_MS,
  queued,
  said,
  SEEN_MS,
  type World,
} from './next-in-line-world.ts'

/** One session waits, its card there, and the person leaves. */
async function left(t: TestContext, options: Parameters<typeof queued>[1] = {}, locked = false): Promise<World> {
  const w = await queued(t, options)
  w.open('s1', '修登录')
  w.stops('s1', '旧设备要不要强制退出？')
  await w.settle()
  w.leaves(locked)
  return w
}

test('away for 15 minutes with a session waiting, the phone rings once: the card is sent anew and the one before shrinks to a line', async (t) => {
  const w = await left(t)
  await w.pass(AWAY_MS - TICK_MS)
  assert.equal(w.cards().length, 1)
  await w.pass(SEEN_MS)
  const [before = '', card = ''] = w.cards()
  assert.equal(w.cards().length, 2)
  assert.match(w.shows(before).text, /叫过一次，看最新的那张/)
  assert.equal(w.shows(before).buttons.size, 0)
  assert.equal(w.shows(card).title, '1 个会话在等你')
  const content = JSON.stringify(w.side().posted.at(-1)?.content)
  assert.match(content, /1 个会话在等你。最久的是「修登录」：旧设备要不要强制退出？/)
  // Another stops, and the bridge starts anew, in the same time away.
  w.open('s2')
  w.stops('s2')
  await w.pass(AWAY_MS)
  await w.restart()
  await w.pass(AWAY_MS)
  assert.equal(w.cards().length, 2)
  assert.match(w.shows(card).text, /修登录/)
  const [rang] = logLines(w.logFile).filter(({ event }) => event === 'next-in-line.rang')
  assert.deepEqual(
    [rang?.['detail']].map((detail) => (detail as { due: number }).due),
    [1],
  )
  // Back, and away again.
  w.comesBack()
  await w.pass(SEEN_MS)
  w.leaves()
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 3)
})

test('a locked screen is soon away, but a session rings only after five minutes', async (t) => {
  const w = await left(t, {}, true)
  await w.pass(STOPPED_MS - TICK_MS)
  assert.equal(w.cards().length, 1)
  await w.pass(SEEN_MS + TICK_MS)
  assert.equal(w.cards().length, 2)
})

test('at the computer nothing rings, however long a session waits, nor with away_after off, nor when it cannot be told', async (t) => {
  const w = await left(t)
  w.comesBack()
  await w.pass(AWAY_MS + STOPPED_MS)
  assert.equal(w.cards().length, 1)
  w.tells(new Error('ioreg 不在'))
  await w.pass(AWAY_MS)
  assert.equal(w.cards().length, 1)
  assert.ok(logLines(w.logFile).some(({ event }) => event === 'next-in-line.no-presence'))
})

test('with away_after off nothing rings, nor is the person looked for', async (t) => {
  const w = await left(t, { reminder: ['away_after: off'] })
  const before = person.asked
  await w.pass(AWAY_MS + SEEN_MS)
  assert.deepEqual([w.cards().length, person.asked], [1, before])
})

test('a session taken over rings in its own topic: in that time away the queue does not ring, answered or not', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.open('s2')
  w.stops('s1')
  w.rings('s1')
  await w.settle()
  w.leaves()
  await w.pass(MINUTE_MS)
  w.stops('s1', '在它的话题里响的')
  w.rings('s1')
  w.stops('s2')
  await w.pass(AWAY_MS + SEEN_MS)
  // Answered from the phone, it waits no more: the phone rang all the same.
  w.does('s1', 'busy')
  await w.pass(AWAY_MS)
  assert.equal(w.cards().length, 1)
  w.comesBack()
  await w.pass(TICK_MS)
  w.leaves()
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
})

test('what rang in a topic before the person left does not count, nor a turn they interrupted as they went', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.open('s2')
  w.stops('s1')
  w.rings('s1')
  w.stops('s2')
  await w.settle()
  w.leaves()
  await w.walk(50)
  w.stops('s1', '做到一半', 'interrupted')
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
})

test('an answer written on the card its turn began with rang for nobody: the queue rings for it, and for others', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.stops('s1')
  w.rings('s1')
  w.does('s1', 'busy')
  w.leaves()
  await w.pass(MINUTE_MS)
  w.stops('s1', '想好了：这么做')
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
  assert.match(w.queue().text, /想好了：这么做/)
})

test('/compact run in a session taken over as they leave is no answer: it stopped when it did before, and the queue rings for another', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.open('s2')
  w.stops('s1')
  w.rings('s1')
  w.stops('s2')
  await w.settle()
  const at = w.clock.now()
  w.does('s1', 'busy')
  w.leaves()
  await w.pass(MINUTE_MS)
  const { updates = [] } = w.histories.get('s1') ?? {}
  w.histories.set('s1', { updates: [...updates, entry('notice', w.clock.now(), {})], lastUuid: 'c' })
  w.does('s1', 'idle')
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
  assert.equal(w.queue().text.split(`${clockText(at)} 停下`).length - 1, 2)
})

test('a permission asked in the topic after a turn was interrupted and another begun rings there: the queue is silent', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.open('s2')
  w.stops('s2')
  w.does('s1', 'busy')
  w.interrupts('s1')
  await w.settle()
  w.does('s1', 'busy')
  w.leaves()
  await w.pass(MINUTE_MS)
  w.histories.set('s1', { updates: [said(w.clock.now(), '先看看')], lastUuid: 'u' })
  w.does('s1', 'waiting', 'permission prompt')
  w.rings('s1')
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 1)
})

test('a turn interrupted as they go is none to ring for, in a topic or without one', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.open('s2')
  for (const sessionId of ['s1', 's2']) {
    w.does(sessionId, 'busy')
    w.histories.set(sessionId, { updates: [said(w.clock.now(), '做到一半')], lastUuid: 'u' })
    w.interrupts(sessionId)
  }
  w.leaves(true)
  await w.pass(AWAY_MS)
  assert.equal(w.queue().title, '2 个会话在等你')
  assert.equal(w.cards().length, 1)
})

test('interrupted, then answered on a card that was there while the bridge was off: the queue rings for the answer', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.stops('s1')
  w.does('s1', 'busy')
  w.interrupts('s1')
  await w.settle()
  const later = w.clock.now() + 3 * MINUTE_MS
  w.histories.set('s1', { updates: [said(later, '新的回答，等你定')], lastUuid: 'v', ended: 'answer' })
  w.clock.advance(5 * MINUTE_MS)
  await w.restart()
  await w.settle()
  assert.match(w.queue().text, /新的回答，等你定/)
  w.leaves(true)
  await w.pass(STOPPED_MS)
  assert.equal(w.cards().length, 2)
})

test('a subagent asks hours after its call was made: the session stopped as it asked, and rings five minutes after', async (t) => {
  const w = await queued(t)
  w.open('s1', '子代理')
  w.does('s1', 'busy')
  w.histories.set('s1', { updates: [entry('tool_call', w.clock.now(), {})], lastUuid: 'u' })
  w.leaves(true)
  w.clock.advance(3 * 60 * MINUTE_MS)
  w.does('s1', 'waiting', 'permission prompt')
  await w.pass(STOPPED_MS - SEEN_MS)
  assert.deepEqual([w.queue().title, w.cards().length], ['1 个会话在等你', 1])
  await w.pass(2 * SEEN_MS)
  assert.equal(w.cards().length, 2)
})

test('what a session was held up on before the queue was there stopped it when its transcript says', async (t) => {
  const w = await queued(t)
  w.open('s1', '早就停了')
  w.histories.set('s1', { updates: [entry('tool_call', w.clock.now() - 3 * 60 * MINUTE_MS, {})], lastUuid: 'u' })
  w.does('s1', 'busy')
  w.does('s1', 'waiting', 'permission prompt')
  await w.settle()
  assert.equal(w.queue().title, '1 个会话在等你')
  // As on the first start with the plugin: it has nothing of the session.
  const db = new DatabaseSync(w.store)
  db.exec("DELETE FROM plugin_kv WHERE plugin = 'next-in-line' AND key = 'stop:s1'")
  db.close()
  await w.restart()
  w.does('s1', 'waiting', 'permission prompt')
  await w.settle()
  assert.equal(w.queue().title, '没有会话在等你')
  assert.match(w.queue().text, /早就停了/)
})

test('a question asked in the topic rings there, whichever comes first, its card or that the session waits', async (t) => {
  for (const isFirst of [true, false]) {
    await t.test(isFirst ? 'its card' : 'that it waits', async (t2) => {
      const w = await queued(t2, { beside: [QUESTIONS] })
      await w.session('s1', { name: '修登录' })
      w.does('s1', 'busy')
      w.leaves(true)
      await w.pass(2 * MINUTE_MS)
      w.histories.set('s1', { updates: [entry('tool_call', w.clock.now(), {})], lastUuid: 'u' })
      if (!isFirst) w.does('s1', 'waiting', 'input needed')
      const { threadId } = w.via().bindings.get('s1') ?? {}
      const question = { question: '强制退出吗？', header: '', multiSelect: false, options: [] }
      const answered = w.asks(askPath('s1', 'q1'), { asked: { kind: 'choice', questions: [question] } })
      await until(() => w.side().posted.some((message) => message.threadId === threadId))
      await w.walk(3000)
      if (isFirst) w.does('s1', 'waiting', 'input needed')
      await w.pass(AWAY_MS)
      assert.equal(w.queue().title, '1 个会话在等你')
      assert.equal(w.cards().length, 1)
      await answered
    })
  }
})

test('taken over from the queue as they go, a session rings no more; once it is held up on what its topic does not show, it does', async (t) => {
  const w = await queued(t, { takeover: true })
  w.open('s1', '一')
  w.stops('s1', '要不要提交？')
  await w.settle()
  await w.presses(w.cards().at(-1) ?? '', '在飞书接管')
  w.leaves(true)
  await w.pass(AWAY_MS)
  assert.equal(w.cards().length, 1)
  w.does('s1', 'busy')
  w.does('s1', 'waiting', 'dialog open')
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
})

test('an answer that rings while they still sit there does not count for the time after they left', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.open('s2')
  w.does('s2', 'busy')
  w.does('s1', 'busy')
  w.leaves()
  await w.walk(10_000)
  w.stops('s1', '答完了')
  w.rings('s1')
  await w.pass(20 * MINUTE_MS)
  assert.equal(w.cards().length, 1)
  w.stops('s2', '要不要提交？')
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
})

test('an answer that rings counts though the next turn begins at once, and though another card is on its way', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.open('s2')
  w.does('s1', 'busy')
  w.leaves(true)
  await w.pass(2 * MINUTE_MS)
  w.stops('s1', '先这样，等后台的')
  w.rings('s1')
  w.does('s1', 'busy')
  await w.pass(MINUTE_MS)
  w.stops('s2', '要不要提交？')
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 1)
})

test('held up in the turn after one that was interrupted, with nothing said in its topic: the queue rings for it', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.stops('s1')
  w.rings('s1')
  w.does('s1', 'busy')
  w.interrupts('s1')
  await w.settle()
  w.does('s1', 'busy')
  w.leaves()
  await w.pass(MINUTE_MS)
  w.histories.set('s1', { updates: [said(w.clock.now(), '先看看')], lastUuid: 'u' })
  w.does('s1', 'waiting', 'permission prompt')
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
})

test('the lid opened on the lock screen after a sleep: the person sits there, whether they type at once or not', async (t) => {
  const w = await left(t, {}, true)
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
  for (const typing of [false, true]) {
    w.comesBack()
    await w.pass(TICK_MS)
    w.stops('s1')
    w.leaves(true)
    // Asleep, before it is to ring, until the lid is opened.
    await w.pass(STOPPED_MS - SEEN_MS)
    w.clock.jump(60 * MINUTE_MS)
    if (typing) w.leaves(true)
    await w.pass(3 * TICK_MS)
  }
  w.comesBack()
  await w.pass(MINUTE_MS)
  assert.equal(w.cards().length, 2)
})

test('it rang in a topic, and the desk is bumped before another session waits: the time away goes on', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.open('s2')
  for (const sessionId of ['s1', 's2']) w.does(sessionId, 'busy')
  w.leaves(true)
  await w.pass(2 * MINUTE_MS)
  w.stops('s1')
  w.rings('s1')
  await w.pass(10 * MINUTE_MS)
  w.leaves(true)
  await w.pass(5 * MINUTE_MS)
  w.stops('s2')
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 1)
})

test('interrupted, then set to work again: the end of that turn is one to ring for, though nothing says how it ended', async (t) => {
  const w = await queued(t)
  w.open('s1', '修登录')
  w.does('s1', 'busy')
  w.interrupts('s1')
  await w.settle()
  w.leaves(true)
  w.stops('s1', '改好了，要不要提交？')
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.match(w.queue().text, /要不要提交/)
  assert.equal(w.cards().length, 2)
})

test('a time away goes on while the desk is bumped on the locked screen, and over a sleep: it rings once', async (t) => {
  const w = await left(t, {}, true)
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
  for (let n = 0; n < 2; n += 1) {
    w.leaves(true)
    await w.pass(10 * MINUTE_MS)
  }
  // The time since the last touch does not count what the computer slept.
  let slept = 0
  w.leaves(true, () => slept)
  await w.pass(2 * MINUTE_MS)
  slept = 60 * MINUTE_MS
  w.clock.jump(slept)
  await w.pass(10 * MINUTE_MS)
  assert.equal(w.cards().length, 2)
})

/** Feishu takes no reply from now on, until what this gives back is called. */
function outage(): () => void {
  const { side } = fakeService
  const reply = side.reply.bind(side)
  side.reply = () => {
    throw new FeishuError('transient', '连不上飞书')
  }
  return () => {
    side.reply = reply
  }
}

test('Feishu out of reach when it is to ring: it rings once it is back, but not when the person is by then', async (t) => {
  const w = await left(t)
  let back = outage()
  await w.pass(AWAY_MS + 5 * MINUTE_MS)
  // The card there goes on showing the queue meanwhile.
  assert.equal(w.queue().title, '1 个会话在等你')
  w.comesBack()
  await w.pass(MINUTE_MS + TICK_MS)
  back()
  await w.pass(5 * MINUTE_MS)
  assert.equal(w.cards().length, 1)
  w.leaves()
  back = outage()
  await w.pass(AWAY_MS + 5 * MINUTE_MS)
  back()
  await w.pass(2 * MINUTE_MS)
  assert.equal(w.cards().length, 2)
})

test('Feishu out of reach when it is to ring, and the first to come through is an answer in a topic: it rings there alone', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.open('s2')
  w.stops('s2')
  await w.settle()
  w.does('s1', 'busy')
  w.leaves(true)
  const back = outage()
  await w.pass(STOPPED_MS + 2 * MINUTE_MS)
  back()
  w.stops('s1', '答完了')
  w.rings('s1')
  await w.pass(AWAY_MS)
  assert.equal(w.cards().length, 1)
})

test('it rang, Feishu hangs, and the desk is bumped on the locked screen: the time away goes on', async (t) => {
  const w = await left(t, {}, true)
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
  const goesOn = fakeService.hold('patch')
  w.open('s2')
  w.stops('s2')
  await w.pass(4 * MINUTE_MS)
  w.leaves(true)
  await w.pass(4 * MINUTE_MS)
  goesOn()
  await w.pass(5 * MINUTE_MS)
  assert.equal(w.cards().length, 2)
})

test('Feishu out of reach when it is to ring, and nobody waits by the time it is back: it rings for the next who does', async (t) => {
  const w = await left(t)
  const back = outage()
  await w.pass(AWAY_MS + 2 * MINUTE_MS)
  w.does('s1', 'busy')
  await w.pass(MINUTE_MS)
  back()
  await w.pass(3 * MINUTE_MS)
  assert.equal(w.cards().length, 1)
  w.stops('s1', '第二次')
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
  await w.pass(AWAY_MS)
  assert.equal(w.cards().length, 2)
})

test('a conversation of before opened with new sessions taken over at once has no topic yet: it can be entered, and rings', async (t) => {
  const w = await queued(t, { takeover: true })
  await w.reload({ allowlist: [USER], newDirs: [], reminder: ['reply_notice: true'], dirs: ['/'], defaultNew: true })
  w.histories.set('s1', { updates: [said(w.clock.now(), '要不要提交？')], lastUuid: 'u' })
  w.open('s1', '旧会话')
  w.via().sessions.setState('s1', { state: 'idle', waitingFor: null, promptId: null })
  await w.settle()
  await w.pass(MINUTE_MS)
  assert.equal(w.via().takeover.get('s1')?.enabled, true)
  assert.deepEqual([...w.queue().buttons.keys()], ['在飞书接管'])
  w.leaves()
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
})

test('they come back while nobody waits, and go again: that is another time away', async (t) => {
  const w = await left(t)
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
  w.does('s1', 'busy')
  // It cannot be told for a while: they are looked for all the same.
  w.tells(new Error('ioreg 不在'))
  await w.pass(MINUTE_MS)
  w.comesBack()
  await w.pass(MINUTE_MS)
  // Locked at once: no later look finds them back at the computer.
  w.leaves(true)
  w.stops('s1', '新的')
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 3)
})

test('a ring whose answer was lost as they came back is not taken for the ring of the next time away', async (t) => {
  const w = await left(t)
  dedupes()
  await w.pass(AWAY_MS)
  losesAnswer()
  for (let gone = 0; w.cards().length === 1 && gone < MINUTE_MS; gone += TICK_MS) await w.pass(TICK_MS)
  assert.equal(w.cards().length, 2)
  w.comesBack()
  await w.pass(MINUTE_MS + TICK_MS)
  w.leaves()
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 3)
})

test('turned off while they are away, it looks for them no more', async (t) => {
  const w = await left(t)
  await w.pass(AWAY_MS + SEEN_MS)
  await w.save(['away_after: off'])
  // The new generation looks once, for its log.
  await quiet()
  const before = person.asked
  await w.pass(MINUTE_MS)
  assert.equal(person.asked, before)
})

test('a card of what a session is held up on that came as they sat there counts, though it was there before the session said that it waits', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.does('s1', 'busy')
  w.rings('s1')
  await w.walk(3000)
  w.histories.set('s1', { updates: [entry('tool_call', w.clock.now(), {})], lastUuid: 'u' })
  w.does('s1', 'waiting', 'permission prompt')
  await w.settle()
  w.leaves()
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.queue().title, '1 个会话在等你')
  assert.equal(w.cards().length, 1)
})

test('a long answer whose card came before they left takes nothing from one that rang since', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '一' })
  await w.session('s2', { name: '二' })
  w.open('s3')
  for (const sessionId of ['s1', 's2', 's3']) w.does(sessionId, 'busy')
  const before = w.clock.now()
  w.leaves(true)
  await w.pass(2 * MINUTE_MS)
  w.stops('s1')
  w.rings('s1')
  w.stops('s2')
  w.rings('s2', before)
  w.stops('s3')
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 1)
})

test('a setting changed from the phone after it rang brings no second ring', async (t) => {
  const w = await left(t)
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
  await w.save(['away_after: 30m'])
  await w.pass(30 * MINUTE_MS)
  assert.equal(w.cards().length, 2)
})

test('back and away again while the bridge was off is another time away', async (t) => {
  const w = await left(t)
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
  w.clock.advance(60 * MINUTE_MS)
  w.leaves()
  w.clock.advance(AWAY_MS)
  await w.restart()
  w.stops('s1', '新的')
  await w.pass(STOPPED_MS + SEEN_MS)
  assert.equal(w.cards().length, 3)
})

test('a setting saved while the card that rings is on its way: it is there once', async (t) => {
  const w = await left(t)
  dedupes()
  await w.pass(AWAY_MS)
  const goesOn = fakeService.hold('reply')
  await w.pass(SEEN_MS)
  const saved = w.save(['away_after: 10m'])
  await quiet()
  goesOn()
  await saved
  await w.pass(30 * MINUTE_MS)
  assert.equal(w.cards().length, 2)
  assert.equal(fakeService.calls('reply').length, 3)
  assert.match(w.shows(w.cards()[0] ?? '').text, /看最新的那张/)
})

/** An executable of the test's own in place of `ioreg`, which says `root` of the console and `input` of the keyboard. */
function ioreg(t: TestContext, root: string, input: string): string {
  const path = join(scratch(t, ''), 'ioreg')
  writeFileSync(path, `#!/bin/sh\nif [ "$2" = Root ]; then echo '${root}'; else echo '${input}'; fi\n`, { mode: 0o755 })
  return path
}

test('ioreg says how long nothing was touched, and whether the screen is locked, when it does; without the first it is an error', async (t) => {
  assert.equal(IOREG, '/usr/sbin/ioreg')
  const idle = '      "HIDIdleTime" = 30070995166'
  assert.deepEqual(await presence(ioreg(t, '"IOConsoleLocked" = No', idle)), { locked: false, idleMs: 30_070 })
  assert.deepEqual(await presence(ioreg(t, '"IOConsoleLocked" = Yes', idle)), { locked: true, idleMs: 30_070 })
  assert.deepEqual(await presence(ioreg(t, '', idle)), { locked: null, idleMs: 30_070 })
  await assert.rejects(presence(ioreg(t, '', '')), /does not say/)
  await assert.rejects(presence(join(scratch(t, ''), 'none')), /ioreg failed/)
})
