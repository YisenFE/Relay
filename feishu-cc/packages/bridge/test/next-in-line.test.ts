// The `next-in-line` plugin (spec §12), 叫号机, as the person sees it, on the real core and the fake Feishu
// (test/next-in-line-world.ts): who is on its card, for what and in what order, how one gets from there into a session's
// topic, and what becomes of the topic and the card when Feishu refuses or cannot be reached. When the phone rings is in
// next-in-line-bell.test.ts.

import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { defaults } from '../src/host/config-schema.ts'
import type { FactoryInput, Json } from '../src/host/contract.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { LINES } from '../src/plugins/next-in-line/cards.ts'
import { plugin } from '../src/plugins/next-in-line/index.ts'
import { RETRY_MS, SOON_MS, TICK_MS } from '../src/plugins/next-in-line/queue.ts'
import { ASIDE_MS, ASK_MS, COMING_MS } from '../src/plugins/next-in-line/stops.ts'
import { linkTo, quiet, seen, USER } from './chat-world.ts'
import { fakeService } from './fake-feishu-service.ts'
import { wired } from './fixtures/wired.ts'
import { until } from './helpers.ts'
import {
  AWAY_MS,
  clockText,
  dedupes,
  entry,
  linkOn,
  losesAnswer,
  MINUTE_MS,
  queued,
  said,
  SEEN_MS,
  type World,
} from './next-in-line-world.ts'

/** How many topics were made: each has a first message in the main chat. */
function roots(w: World): number {
  return w.side().posted.filter(({ threadId }) => threadId === null).length
}

test('the queue has a topic of its own, whose first message leads into it, and one card there: who waits, for what, since when, the longest first', async (t) => {
  const w = await queued(t)
  w.open('s1', '修登录')
  w.open('s2')
  const at = w.clock.now()
  w.stops('s1', '# 结论\n\n过期时间改好了。\n\n还差一件事：旧设备要不要**强制退出**？')
  await w.pass(MINUTE_MS)
  w.stops('s2', '改好了，要不要提交？')
  await w.settle()
  assert.equal(w.side().posted.length, 2)
  const [root, card] = w.side().posted
  assert.deepEqual([root?.threadId, card?.threadId === null], [null, false])
  const first = w.shows(root?.messageId ?? '')
  assert.equal(first.title, '叫号机')
  assert.match(linkOn(first, '打开叫号机'), /open_thread_id=/)
  const { title, text, buttons } = w.queue()
  assert.equal(title, '2 个会话在等你')
  assert.match(text, /^\*\*修登录\*\*\n结论 过期时间改好了。 还差一件事：旧设备要不要强制退出？\n/)
  assert.ok(text.includes(`${clockText(at)} 停下 · project`))
  assert.match(text, /\*\*project · s2\*\*\n改好了，要不要提交？\n/)
  assert.deepEqual([...buttons.keys()], ['在飞书接管'])
  assert.deepEqual(buttons.get('在飞书接管'), { action: 'takeover.on', sessionId: 's2' })
})

test('a session answered goes from the card, and one that stops comes, with no message sent: nothing rings', async (t) => {
  const w = await queued(t)
  w.open('s1', '修登录')
  w.stops('s1')
  await w.settle()
  w.does('s1', 'busy')
  await w.settle()
  assert.equal(w.queue().title, '没有会话在等你')
  assert.match(w.queue().text, /会自己出现在这里/)
  w.stops('s1', '第二次停下')
  await w.settle()
  assert.match(w.queue().text, /第二次停下/)
  w.via().sessions.setLiveness('s1', 'detached')
  await w.settle()
  assert.equal(w.queue().title, '没有会话在等你')
  assert.equal(w.side().posted.length, 2)
})

test('"在飞书接管" takes the session over; once its topic is there, "进话题" opens it', async (t) => {
  const w = await queued(t, { takeover: true })
  w.open('s1', '修登录')
  w.stops('s1')
  await w.settle()
  const card = w.cards()[0] ?? ''
  const topic = fakeService.hold('reply')
  assert.equal((await w.presses(card, '在飞书接管')).toast, '已接管')
  await w.settle()
  assert.match(w.shows(card).text, /正在建它的话题/)
  assert.equal(w.shows(card).buttons.size, 0)
  topic()
  await until(() => w.via().bindings.get('s1') !== undefined)
  await w.settle()
  const bound = w.via().bindings.get('s1')
  assert.ok(bound)
  const link = linkOn(w.shows(card), '进话题')
  assert.ok(link.includes(`open_thread_id=${bound.threadId}`), link)
})

test('one taken over whose topic did not come has the button that makes it', async (t) => {
  const w = await queued(t, { takeover: true })
  w.open('s1', '修登录')
  w.stops('s1')
  await w.settle()
  const card = w.cards()[0] ?? ''
  fakeService.next('send', new FeishuError('transient', '连不上飞书'))
  await w.presses(card, '在飞书接管')
  await w.settle()
  assert.match(w.shows(card).text, /正在建它的话题/)
  await w.pass(COMING_MS + TICK_MS)
  assert.deepEqual([...w.shows(card).buttons.keys()], ['在飞书接管'])
  await w.presses(card, '在飞书接管')
  await until(() => w.via().bindings.get('s1') !== undefined)
  await w.settle()
  assert.deepEqual([...w.shows(card).buttons.keys()], ['进话题'])
})

test('a session taken over is entered with one tap', async (t) => {
  const w = await queued(t)
  await w.session('s1', { name: '修登录' })
  w.stops('s1')
  await w.settle()
  assert.deepEqual([...w.queue().buttons], [['进话题', linkTo('s1')]])
})

test('what a session is held up on is said: the call to allow, the question, a dialog; and a turn that was interrupted', async (t) => {
  const w = await queued(t)
  w.open('s1')
  const cases: readonly (readonly [string, Json, RegExp])[] = [
    ['permission prompt', { name: 'Bash', rest: '(rm -r out)', tally: null }, /等你批准：Bash\(rm -r out\)/],
    ['permission prompt', null, /停在确认框上，等你允许或拒绝/],
    [
      'input needed',
      { name: 'Question', rest: '(只导出本页，还是全部？)', tally: null },
      /问你：只导出本页，还是全部？/,
    ],
    ['input needed', null, /问了你一个问题/],
    ['dialog open', null, /要在电脑上操作/],
    ['something new', null, /停下来等你操作/],
  ]
  for (const [waitingFor, look, wanted] of cases) {
    w.does('s1', 'busy')
    const call = look === null ? [] : [entry('tool_call', w.clock.now(), { look })]
    w.histories.set('s1', { updates: [said(w.clock.now(), '先看看'), ...call], lastUuid: 'u' })
    w.does('s1', 'waiting', waitingFor)
    await w.settle()
    assert.match(w.queue().text, wanted)
  }
  w.stops('s1', '做到一半', 'interrupted')
  await w.settle()
  assert.match(w.queue().text, /被打断了，等你说下一句/)
  const words = 'API Error: Connection lost mid-response.'
  w.does('s1', 'busy')
  w.histories.set('s1', { updates: [said(w.clock.now(), words)], lastUuid: 'u', ended: 'error' })
  w.does('s1', 'idle')
  await w.settle()
  assert.match(w.queue().text, /出错停下了，不会自己恢复：API Error: Connection lost mid-response/)
  // `$.turn.abort` leaves no mark in the transcript: it looks answered; the mod says so, before "idle" or after.
  for (const idleFirst of [true, false]) {
    w.stops('s1')
    await w.settle()
    w.does('s1', 'busy')
    const now = { waitingFor: null, promptId: 'p-1' }
    const ended = { interrupted: true, reason: 'aborted' }
    if (idleFirst) w.does('s1', 'idle')
    w.via().sessions.setState('s1', { ...now, state: idleFirst ? 'idle' : 'busy', ended })
    w.does('s1', 'idle')
    await w.settle()
    assert.match(w.queue().text, /被打断了，等你说下一句/)
  }
})

test('an answer of marks alone, and a transcript that cannot be read, claim nothing', async (t) => {
  const w = await queued(t)
  w.open('s1')
  w.stops('s1', '---')
  await w.settle()
  assert.match(w.queue().text, /停下来了，等你说下一句/)
  w.does('s1', 'busy')
  wired.answer = (request) => (request.op === 'history' ? { failed: '读不了' } : undefined)
  w.does('s1', 'idle')
  await w.settle()
  assert.match(w.queue().text, /停下来了，等你说下一句/)
})

/** An answer too long for a line. */
const LONG = `过期时间改成统一用毫秒了。\n\n还差一件事：旧设备要不要强制退出？\n\n- 退出：${'所有人要重新登录一次'.repeat(8)}\n- 不退：旧登录最多再活 7 天`

test('a session stopped for a minute with much to read has a model say what it wants, once for a stop; its own last words are there before', async (t) => {
  const w = await queued(t)
  const asked = w.model(() => '要你定：旧设备强制退出吗？\n退则全员重登')
  w.open('s1')
  w.stops('s1', LONG)
  await w.settle()
  assert.match(w.queue().text, /退出：所有人要重新登录一次/)
  assert.deepEqual(asked, [])
  await w.pass(ASK_MS)
  await w.settle()
  assert.deepEqual(asked, [['s1', LONG]])
  assert.match(w.queue().text, /\n要你定：旧设备强制退出吗？ 退则全员重登\n/)
  assert.equal(w.side().posted.length, 2)
  // Read again after a restart, it is the same stop: nobody pays for it twice.
  await w.restart()
  await w.settle()
  await w.pass(2 * TICK_MS)
  assert.equal(asked.length, 1)
  assert.match(w.queue().text, /要你定：旧设备强制退出吗？/)
  // Nor when a dialog is opened and closed, or the terminal, which leave the stop as it was.
  w.does('s1', 'waiting', 'dialog open')
  await w.settle()
  w.does('s1', 'idle')
  await w.pass(2 * TICK_MS)
  w.via().sessions.setLiveness('s1', 'detached')
  await w.settle()
  w.open('s1')
  w.via().sessions.setState('s1', { state: 'idle', waitingFor: null, promptId: null })
  await w.pass(ASK_MS + 2 * TICK_MS)
  assert.equal(asked.length, 1)
  assert.match(w.queue().text, /要你定：旧设备强制退出吗？/)
  // The next stop is another one.
  w.stops('s1', `${LONG}。再问一次`)
  await w.settle()
  assert.doesNotMatch(w.queue().text, /要你定/)
  await w.pass(ASK_MS + TICK_MS)
  assert.equal(asked.length, 2)
})

test('a model that does not answer is asked once, and the last words stay; short words, a question and an interruption need none', async (t) => {
  const w = await queued(t)
  const asked = w.model(() => undefined)
  for (const id of ['s1', 's2', 's3', 's4']) w.open(id)
  w.stops('s1', LONG)
  w.stops('s2', '改好了，要不要提交？')
  w.stops('s3', LONG, 'interrupted')
  w.stops('s4', LONG)
  w.does('s4', 'waiting', 'permission prompt')
  await w.pass(ASK_MS + 4 * TICK_MS)
  assert.deepEqual(
    asked.map(([id]) => id),
    ['s1'],
  )
  assert.match(w.queue().text, /退出：所有人要重新登录一次/)
})

test('a very long answer is asked about by its start and its end; what is said of a stop that is over is dropped', async (t) => {
  const w = await queued(t)
  const asked = w.model(() => {
    w.does('s1', 'busy')
    return '要你定：旧的'
  })
  w.open('s1')
  w.stops('s1', `开头${'中'.repeat(9000)}结尾`)
  await w.pass(ASK_MS + 2 * TICK_MS)
  const text = asked[0]?.[1] ?? ''
  assert.ok(text.startsWith('开头') && text.endsWith('结尾'))
  assert.equal(text.length, 4000 + '\n……\n'.length)
  assert.equal(w.queue().title, '没有会话在等你')
  w.stops('s1', LONG)
  await w.settle()
  assert.doesNotMatch(w.queue().text, /要你定：旧的/)
})

test('a session nothing was ever said in is not called; a slash command changes nothing of since when one waits', async (t) => {
  const w = await queued(t)
  w.open('s1')
  w.does('s1', 'idle')
  await w.settle()
  assert.equal(w.queue().title, '没有会话在等你')
  const at = w.clock.now()
  w.stops('s1')
  await w.pass(10 * MINUTE_MS)
  const { updates = [] } = w.histories.get('s1') ?? {}
  const command = [entry('command', w.clock.now(), { text: '/model' }), entry('command_output', w.clock.now(), {})]
  w.histories.set('s1', { updates: [...updates, ...command], lastUuid: 'o' })
  w.does('s1', 'waiting', 'dialog open')
  w.does('s1', 'idle')
  await w.settle()
  assert.ok(w.queue().text.includes(`${clockText(at)} 停下`))
})

test('a session stopped for two hours is folded away, and has no phone ring; one met long after it stopped is there at once', async (t) => {
  const w = await queued(t)
  w.open('s1', '修登录')
  w.open('s2', '旧的')
  w.does('s2', 'busy')
  w.histories.set('s2', { updates: [said(w.clock.now() - 30 * 3_600_000, '很久以前')], lastUuid: 'u' })
  w.does('s2', 'idle')
  w.stops('s1')
  await w.settle()
  assert.equal(w.queue().title, '1 个会话在等你')
  const data = (): string => JSON.stringify(w.side().updates.at(-1)?.card ?? w.side().posted.at(-1)?.content)
  assert.match(data(), /停了两小时以上的 1 个/)
  assert.match(w.queue().text, /\*\*旧的\*\*\n很久以前\n(昨天|\d+月\d+日) \d\d:\d\d 停下/)
  await w.pass(ASIDE_MS)
  assert.equal(w.queue().title, '没有会话在等你')
  assert.match(data(), /停了两小时以上的 2 个/)
  w.leaves()
  await w.pass(AWAY_MS + SEEN_MS)
  assert.equal(w.cards().length, 1)
})

test('a long queue shows its first lines and says how many more there are', async (t) => {
  const w = await queued(t)
  for (let n = 0; n < LINES + 3; n += 1) {
    w.open(`s${String(n)}`, `会话${String(n)}`)
    w.stops(`s${String(n)}`)
    await w.walk(1000)
  }
  await w.settle()
  const { title, text } = w.queue()
  assert.equal(title, `${String(LINES + 3)} 个会话在等你`)
  assert.match(text, /还有 3 个，前面的回掉了就排上来/)
  assert.doesNotMatch(text, new RegExp(`会话${String(LINES)}\\b`))
})

test('the bridge started again goes on with the same topic and card, and reads what the sessions went through meanwhile', async (t) => {
  const w = await queued(t)
  w.open('s1', '修登录')
  w.stops('s1', '第一次')
  await w.settle()
  await w.walk(MINUTE_MS)
  w.histories.set('s1', { updates: [said(w.clock.now(), '后来说的')], lastUuid: 'v' })
  await w.restart()
  // The mod registers again: the same state, no turn.
  w.via().sessions.setState('s1', { state: 'idle', waitingFor: null, promptId: null })
  await w.settle()
  assert.match(w.queue().text, /后来说的/)
  assert.equal(w.side().posted.length, 2)
})

test('the last words of a turn that reach the transcript after the session stopped are on the card', async (t) => {
  const w = await queued(t)
  w.open('s1')
  w.does('s1', 'busy')
  w.histories.set('s1', { updates: [said(w.clock.now(), '还没写完')], lastUuid: 'u' })
  w.does('s1', 'idle')
  // Another change has the card drawn before that.
  w.open('s2')
  w.stops('s2')
  await w.walk(SOON_MS)
  await quiet()
  w.histories.set('s1', { updates: [said(w.clock.now(), '写完了')], lastUuid: 'v' })
  await w.settle()
  assert.match(w.queue().text, /写完了/)
  assert.doesNotMatch(w.queue().text, /还没写完/)
})

test('Feishu out of reach: the topic, the card and what becomes of the one before come once it is back, each once', async (t) => {
  const down = new FeishuError('transient', '连不上飞书')
  const w = await queued(t)
  w.open('s1', '修登录')
  // The round the plugin starts with, and that of the stop.
  fakeService.next('send', down)
  fakeService.next('send', down)
  w.stops('s1')
  await w.settle()
  assert.equal(w.side().posted.length, 0)
  fakeService.next('reply', down)
  await w.pass(RETRY_MS + TICK_MS)
  assert.equal(w.side().posted.length, 1)
  await w.pass(RETRY_MS + TICK_MS)
  assert.equal(w.side().posted.length, 2)
  const uuids = fakeService.calls('send').map((args) => (args[2] as { uuid: string }).uuid)
  assert.equal(new Set(uuids).size, 1)
  w.leaves()
  fakeService.next('patch', down)
  await w.pass(AWAY_MS + RETRY_MS + SEEN_MS)
  assert.equal(w.cards().length, 2)
  assert.match(w.shows(w.cards()[0] ?? '').text, /看最新的那张/)
})

test('a card that can be changed no more is followed by a new one; a topic recalled, by a new topic', async (t) => {
  const w = await queued(t)
  w.open('s1', '修登录')
  w.stops('s1')
  await w.settle()
  // Sent 14 days ago.
  fakeService.refuse('patch', 230031)
  w.stops('s1', '第二次')
  await w.settle()
  assert.equal(w.cards().length, 2)
  assert.match(w.queue().text, /第二次/)
  fakeService.refuse('patch', 230011)
  fakeService.refuse('reply', 230011)
  w.stops('s1', '第三次')
  await w.settle()
  await w.pass(RETRY_MS + TICK_MS)
  assert.equal(roots(w), 2)
  assert.match(w.queue().text, /第三次/)
})

test('refused for anything else, the topic and its card stay, and the card shows the queue once Feishu takes it', async (t) => {
  const w = await queued(t)
  w.open('s1', '修登录')
  w.stops('s1')
  await w.settle()
  for (const code of [99991663, 230099]) fakeService.refuse('patch', code)
  w.stops('s1', '第二次')
  await w.settle()
  await w.pass(2 * (RETRY_MS + TICK_MS))
  assert.deepEqual([roots(w), w.cards().length], [1, 1])
  assert.match(w.queue().text, /第二次/)
  // Nor is there another topic when it will not take a card sent anew, as one to ring is.
  fakeService.refuse('patch', 230031)
  fakeService.refuse('reply', 99991663)
  w.stops('s1', '第三次')
  await w.settle()
  await w.pass(RETRY_MS + TICK_MS)
  assert.deepEqual([roots(w), w.cards().length], [1, 2])
  assert.match(w.queue().text, /第三次/)
})

test('a session forgotten leaves nothing behind', async (t) => {
  const w = await queued(t)
  w.model(() => '要你定')
  await w.session('s1')
  w.stops('s1', LONG)
  w.rings('s1')
  await w.pass(ASK_MS + 2 * TICK_MS)
  const kept = (): string[] => {
    const db = new DatabaseSync(w.store, { readOnly: true })
    const rows = db.prepare("SELECT key FROM plugin_kv WHERE plugin = 'next-in-line'").all()
    db.close()
    return rows.map((row) => String(row['key'])).filter((key) => key.endsWith(':s1'))
  }
  assert.deepEqual(kept().toSorted(), ['asked:s1', 'stop:s1', 'told:s1'])
  w.via().sessions.setLiveness('s1', 'detached')
  await w.settle()
  w.via().sessions.forget('s1')
  await w.restart()
  await w.settle()
  assert.deepEqual(kept(), [])
})

test('a send whose answer is lost: the message is there once, and shows the queue as it is by the time that is known', async (t) => {
  const w = await queued(t)
  dedupes()
  w.open('s1', '修登录')
  w.stops('s1')
  losesAnswer()
  await w.settle()
  w.does('s1', 'busy')
  await w.pass(RETRY_MS + TICK_MS)
  assert.equal(w.cards().length, 1)
  assert.equal(w.queue().title, '没有会话在等你')
})

test('a directory taken out of Feishu while the card is on its way: its session is not on the card that stays', async (t) => {
  const w = await queued(t)
  dedupes()
  w.open('s1', '机密', '/home/u/secret')
  w.open('s2', '别的')
  w.stops('s1')
  w.stops('s2')
  const goesOn = fakeService.hold('reply')
  await w.settle()
  const saved = w.save([], ['/home/u/project'])
  await quiet()
  goesOn()
  await saved
  await w.settle()
  await w.pass(RETRY_MS)
  assert.equal(w.queue().title, '1 个会话在等你')
  assert.doesNotMatch(w.queue().text, /机密/)
})

test('the first message gets its way into the topic, though Feishu was out of reach just then', async (t) => {
  const w = await queued(t)
  fakeService.next('patch', new FeishuError('transient', '连不上飞书'))
  await w.settle()
  const [root] = w.side().posted
  assert.equal(w.shows(root?.messageId ?? '').buttons.size, 0)
  await w.pass(RETRY_MS + TICK_MS)
  assert.match(linkOn(w.shows(root?.messageId ?? ''), '打开叫号机'), /open_thread_id=/)
})

test('a first message Feishu takes no reply to is not sent over and over; one it will not have changed does not matter', async (t) => {
  const w = await queued(t)
  w.open('s1')
  fakeService.next('reply', new FeishuError('permanent', '不让回'))
  w.stops('s1')
  await w.settle()
  await w.pass(TICK_MS)
  fakeService.next('patch', new FeishuError('permanent', '不让改'))
  await w.pass(RETRY_MS)
  assert.equal(roots(w), 1)
  assert.equal(w.queue().title, '1 个会话在等你')
})

test('before pairing there is nobody to call: nothing is sent, nor a transcript read', async (t) => {
  const w = await queued(t, { paired: false })
  let reads = 0
  wired.answer = (request) => {
    if (request.op === 'history') reads += 1
    return undefined
  }
  w.open('s1')
  w.does('s1', 'idle')
  await w.pass(MINUTE_MS)
  assert.deepEqual([w.side().posted.length, reads], [0, 0])
})

test('a button of an idle reminder, which the queue took the place of, says where to look', async (t) => {
  const w = await queued(t)
  await w.settle()
  const messageId = w.cards()[0] ?? ''
  for (const action of ['snooze', 'mute', 'choose', 'threshold']) {
    const value = { action: `idle-reminder.${action}`, sessionId: 's1' }
    const answer = await fakeService.click({ operator: USER, messageId, value })
    const { text, buttons } = seen(answer?.card?.data)
    assert.match(text, /空闲提醒换成了叫号机/)
    assert.equal(buttons.size, 0)
  }
})

test('/next leads to the queue from the bottom of the main chat', async (t) => {
  const w = await queued(t)
  await w.settle()
  await w.says('/next', null)
  await quiet()
  const { messageId = '', threadId } = w.side().posted.at(-1) ?? {}
  assert.equal(threadId, null)
  assert.match(linkOn(w.shows(messageId), '打开叫号机'), /open_thread_id=/)
})

test('a session renamed is called by its new name', async (t) => {
  const w = await queued(t)
  w.open('s1', '旧名字')
  w.stops('s1')
  await w.settle()
  w.via().sessions.rename('s1', '新名字')
  await w.settle()
  assert.match(w.queue().text, /\*\*新名字\*\*/)
})

test('index.ts makes the plugin on the real command, without starting it', () => {
  assert.deepEqual(plugin.sections, ['security', 'reminder'])
  const made = plugin.factory({ config: defaults() } as unknown as FactoryInput<'security' | 'reminder'>)
  assert.equal(made.name, 'next-in-line')
})
