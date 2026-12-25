// The `idle-reminder` plugin (spec §12) as the person sees it, on the real core and the fake Feishu
// (test/chat-world.ts): when a reminder comes and where, what its buttons do, and what becomes of its card. And the
// rules of when one is due (src/plugins/idle-reminder/wait.ts), alone.

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import type { Json, SessionUpdate } from '../src/host/contract.ts'
import { defaults } from '../src/host/config-schema.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { minutesText } from '../src/plugins/idle-reminder/cards.ts'
import { OLD_MS, RETRY_MS, SNOOZE_MS, TICK_MS } from '../src/plugins/idle-reminder/reminders.ts'
import { dueAt, newWait, thresholdOf } from '../src/plugins/idle-reminder/wait.ts'
import { chatWorld, quiet, seen, USER } from './chat-world.ts'
import { fakeService } from './fake-feishu-service.ts'
import { wired } from './fixtures/wired.ts'
import { logLines, until } from './helpers.ts'

const MINUTE_MS = 60_000
const THRESHOLD_MS = 30 * MINUTE_MS

/** The assistant said `text` at `at`. */
function answer(at: number, text = '测试都通过了'): SessionUpdate {
  const content = { role: 'assistant', text, at }
  return { kind: 'message_chunk', uuid: `u-${String(at)}`, promptId: 'p-1', committed: true, content }
}

/** A bridge with the plugin, and the session `s1`, called 修登录, which has just answered; not taken over by default. */
async function waiting(
  t: TestContext,
  { reminder = [] as readonly string[], takenOver = false, takeover = false, paired = true } = {},
) {
  const w = await chatWorld(t, { reminder: ['reply_notice: true', ...reminder], takeover, paired })
  if (takeover) {
    w.via().sessions.upsert({
      sessionId: 's1',
      agent: 'test-agent',
      configDir: '/home/u/.claude',
      cwd: '/home/u/project',
      transcriptPath: '/home/u/.claude/projects/p/s1.jsonl',
      kind: 'terminal',
      name: '修登录',
      capabilities: [],
    })
    w.via().sessions.setLiveness('s1', 'attached')
  } else await w.session('s1', { name: '修登录', takenOver })
  w.does('s1', 'busy')
  wired.history = { updates: [answer(w.clock.now())], lastUuid: 'u', ended: 'answer' }
  w.does('s1', 'idle')
  await quiet()
  /** Time passes, one check of the plugin after another. */
  const pass = async (ms: number): Promise<void> => {
    for (let gone = 0; gone < ms; gone += TICK_MS) {
      await w.walk(TICK_MS)
      await quiet()
    }
  }
  /** USER presses a button by its value, on the card `messageId`. */
  const press = async (messageId: string, value: Json | undefined) => {
    assert.ok(value !== undefined, 'the button is there')
    const response = await fakeService.click({ operator: USER, messageId, value })
    const card = response?.card === undefined ? undefined : seen(response.card.data)
    return { toast: response?.toast?.content, card }
  }
  return { ...w, pass, press, sentCount: () => w.side().posted.length }
}

test('a session that waited 30 minutes is reminded of in the main chat: which, where, for what, its latest answer, its buttons', async (t) => {
  const w = await waiting(t)
  await w.pass(THRESHOLD_MS - TICK_MS)
  assert.equal(w.sentCount(), 0)
  await w.pass(2 * TICK_MS)
  const { title, text, buttons } = w.shows(await w.posted(1))
  assert.equal(title, '修登录：等了你 30 分钟')
  assert.match(text, /回答完了，等你说下一句/)
  assert.match(text, /最近一次回答的开头\*\*\n测试都通过了/)
  assert.match(text, /目录：\/home\/u\/project/)
  assert.deepEqual([...buttons.keys()], ['在飞书接管', '30 分钟后再提醒', '别再提醒', '改提醒时间'])
  assert.deepEqual(buttons.get('在飞书接管'), { action: 'takeover.on', sessionId: 's1' })
  assert.equal(w.side().posted[0]?.threadId, null)
})

test('the latest answer is shown as one line of plain words, its Markdown taken off', async (t) => {
  const w = await waiting(t)
  const said =
    '## 结论\n\n---\n**目前不建议合入** [MR 1](https://x.y/1)\n\n- 先改 `a_b`\n> 引用\n\n| 项 | 值 |\n| --- | --- |\n| 甲 | 1 |\n```ts\nlet x\n```'
  wired.history = { updates: [answer(w.clock.now(), said)], lastUuid: 'u', ended: 'answer' }
  await w.pass(THRESHOLD_MS + TICK_MS)
  const { text } = w.shows(await w.posted(1))
  assert.match(text, /开头\*\*\n结论 目前不建议合入 MR 1 先改 a_b 引用 项 值 甲 1 let x\n/)
})

test('an answer of marks alone is not quoted', async (t) => {
  const w = await waiting(t)
  wired.history = { updates: [answer(w.clock.now(), '---')], lastUuid: 'u', ended: 'answer' }
  await w.pass(THRESHOLD_MS + TICK_MS)
  assert.doesNotMatch(w.shows(await w.posted(1)).text, /最近一次回答/)
})

/** The turn of `s1` ends, interrupted or not, and the session says it is idle, before that or after. */
function ends(w: Awaited<ReturnType<typeof waiting>>, interrupted: boolean, idleFirst: boolean): void {
  const set = (state: 'busy' | 'idle', ended = false) => {
    const how = { interrupted, reason: interrupted ? 'aborted' : 'answer' }
    const now = { state, waitingFor: null, promptId: 'p-1', ...(ended ? { ended: how } : {}) }
    w.via().sessions.setState('s1', now)
  }
  set('busy')
  // `$.turn.abort` leaves no mark in the transcript: it looks answered.
  wired.history = { updates: [answer(w.clock.now())], lastUuid: 'u', ended: 'answer' }
  if (idleFirst) set('idle')
  set(idleFirst ? 'idle' : 'busy', true)
  set('idle')
}

test('a turn interrupted: the reminder says so, whichever of its end and "idle" came first, and still does once a button is pressed; the next turn answered, it says that', async (t) => {
  const w = await waiting(t)
  for (const [n, idleFirst] of [
    [1, true],
    [2, false],
  ] as const) {
    ends(w, false, true)
    ends(w, true, idleFirst)
    await quiet()
    await w.pass(THRESHOLD_MS + TICK_MS)
    assert.match(w.shows(await w.posted(n)).text, /被中断了，等你说下一句/)
  }
  const { card } = await w.presses(await w.posted(2), '30 分钟后再提醒')
  assert.match(card?.text ?? '', /被中断了，等你说下一句/)
  // Something of the interrupted turn is written after the session said it is idle.
  ends(w, true, true)
  await quiet()
  await w.walk(1000)
  wired.history = { updates: [answer(w.clock.now())], lastUuid: 'u', ended: 'answer' }
  await w.pass(THRESHOLD_MS + 2 * TICK_MS)
  assert.match(w.shows(await w.posted(3)).text, /被中断了，等你说下一句/)
  ends(w, false, false)
  await quiet()
  await w.pass(THRESHOLD_MS + TICK_MS)
  assert.match(w.shows(await w.posted(4)).text, /回答完了，等你说下一句/)
})

test('how the turn ended is read from the transcript when the bridge did not see it; not known, the card claims no answer', async (t) => {
  const w = await waiting(t)
  const { updates = [] } = wired.history ?? {}
  wired.history = { updates, lastUuid: 'u', ended: 'interrupted' }
  await w.pass(THRESHOLD_MS + TICK_MS)
  assert.match(w.shows(await w.posted(1)).text, /被中断了，等你说下一句/)
  w.does('s1', 'busy')
  wired.history = { updates: [answer(w.clock.now())], lastUuid: 'u' }
  w.does('s1', 'idle')
  await w.pass(THRESHOLD_MS + TICK_MS)
  assert.match(w.shows(await w.posted(2)).text, /停下来了，等你说下一句/)
})

test('a dialog waits as an answer does; the card says it is a confirmation', async (t) => {
  const w = await waiting(t)
  w.does('s1', 'busy')
  w.does('s1', 'waiting', 'permission prompt')
  await w.pass(THRESHOLD_MS + TICK_MS)
  assert.match(w.shows(await w.posted(1)).text, /等你允许或拒绝/)
})

test('the person goes on with the session: the card says so and has no button, and the next wait counts from its own start', async (t) => {
  const w = await waiting(t)
  await w.pass(THRESHOLD_MS + TICK_MS)
  const card = await w.posted(1)
  // Both in one turn of the bridge, as one report of the mod may bring them.
  w.does('s1', 'busy')
  w.does('s1', 'idle')
  wired.history = { updates: [answer(w.clock.now())], lastUuid: 'u' }
  assert.equal((await w.cardSays(card, '会话已经继续')).buttons.size, 0)
  await w.pass(THRESHOLD_MS - TICK_MS)
  assert.equal(w.sentCount(), 1)
  await w.pass(2 * TICK_MS)
  assert.equal(w.sentCount(), 2)
})

test('a wait nobody answers is reminded of every 30 minutes, three times, only the latest card with buttons', async (t) => {
  const w = await waiting(t)
  await w.pass(5 * (THRESHOLD_MS + 2 * TICK_MS))
  assert.equal(w.sentCount(), 3)
  const [first, second, third] = [await w.posted(1), await w.posted(2), await w.posted(3)]
  assert.match(w.shows(first).text, /看最新的那张/)
  assert.match(w.shows(second).text, /看最新的那张/)
  assert.equal(w.shows(third).title, '修登录：等了你 1 小时 30 分钟')
})

test('the bridge started again: a wait reminded of is not reminded of again before its time, and its card still works', async (t) => {
  const w = await waiting(t)
  await w.pass(THRESHOLD_MS + TICK_MS)
  const card = await w.posted(1)
  await w.restart()
  // The mod registers again: the same state, no turn.
  w.via().sessions.setState('s1', { state: 'idle', waitingFor: null, promptId: null })
  await w.pass(THRESHOLD_MS - 4 * TICK_MS)
  assert.equal(w.sentCount(), 1)
  assert.equal(w.shows(card).buttons.size, 4)
  w.does('s1', 'busy')
  await w.cardSays(card, '会话已经继续')
})

test('the session went on while the bridge was away: the card is closed at the start, and the wait counts from the new answer', async (t) => {
  const w = await waiting(t)
  await w.pass(THRESHOLD_MS + TICK_MS)
  const card = await w.posted(1)
  await w.walk(MINUTE_MS)
  wired.history = { updates: [answer(w.clock.now())], lastUuid: 'u' }
  await w.restart()
  await w.pass(2 * TICK_MS)
  await w.cardSays(card, '会话已经继续')
  await w.pass(THRESHOLD_MS - 4 * TICK_MS)
  assert.equal(w.sentCount(), 1)
  await w.pass(4 * TICK_MS)
  assert.equal(w.sentCount(), 2)
})

test('a terminal closed: its card says so, and nothing more comes', async (t) => {
  const w = await waiting(t)
  await w.pass(THRESHOLD_MS + TICK_MS)
  w.via().sessions.setLiveness('s1', 'detached')
  await w.cardSays(await w.posted(1), '已经关了')
  await w.pass(2 * THRESHOLD_MS)
  assert.equal(w.sentCount(), 1)
})

test('an old conversation only opened again, and a session nothing was ever said in, are not reminded of', async (t) => {
  const w = await waiting(t)
  wired.history = { updates: [answer(w.clock.now() - OLD_MS - MINUTE_MS)], lastUuid: 'u' }
  await w.pass(2 * THRESHOLD_MS)
  w.does('s1', 'busy')
  wired.history = { updates: [], lastUuid: null }
  w.does('s1', 'idle')
  await w.pass(2 * THRESHOLD_MS)
  assert.equal(w.sentCount(), 0)
})

test('a slash command run in an old conversation begins no wait', async (t) => {
  const w = await waiting(t)
  const content = { text: '/model', at: w.clock.now() }
  const command = { kind: 'command', uuid: 'c', promptId: 'p-1', committed: true, content }
  const printed = { ...command, kind: 'command_output', uuid: 'o' }
  wired.history = { updates: [answer(w.clock.now() - OLD_MS - MINUTE_MS), command, printed], lastUuid: 'o' }
  await w.pass(2 * THRESHOLD_MS)
  assert.equal(w.sentCount(), 0)
})

test('"在飞书接管" takes the session over: the card says so, and the next reminder comes in its topic, with no such button', async (t) => {
  const w = await waiting(t, { takeover: true })
  await w.pass(THRESHOLD_MS + TICK_MS)
  const card = await w.posted(1)
  assert.equal((await w.presses(card, '在飞书接管')).toast, '已接管')
  await w.cardSays(card, '已在飞书接管')
  await until(() => w.via().bindings.get('s1') !== undefined)
  const topic = w.via().bindings.get('s1')?.threadId
  const before = w.sentCount()
  await w.pass(THRESHOLD_MS - 2 * TICK_MS)
  assert.equal(w.sentCount(), before)
  await w.pass(3 * TICK_MS)
  assert.equal(w.sentCount(), before + 1)
  assert.equal(w.side().posted.at(-1)?.threadId, topic)
  const reminded = w.shows(await w.posted(before + 1))
  assert.deepEqual([...reminded.buttons.keys()], ['30 分钟后再提醒', '别再提醒', '改提醒时间'])
})

test('with remind_taken_over off a session taken over gets no reminder', async (t) => {
  const w = await waiting(t, { reminder: ['remind_taken_over: false'], takenOver: true })
  await w.pass(2 * THRESHOLD_MS)
  assert.equal(w.sentCount(), 0)
})

test('"30 分钟后再提醒" has it come 30 minutes later, though it was the last reminder', async (t) => {
  const w = await waiting(t, { reminder: ['threshold: 1m', 'max_times: 1'] })
  await w.pass(MINUTE_MS + TICK_MS)
  const card = await w.posted(1)
  const { toast, card: after } = await w.presses(card, '30 分钟后再提醒')
  assert.equal(toast, '好，30 分钟后再提醒')
  assert.match(after?.text ?? '', /好，30 分钟后再提醒/)
  await w.pass(SNOOZE_MS - TICK_MS)
  assert.equal(w.sentCount(), 1)
  await w.pass(2 * TICK_MS)
  assert.equal(w.sentCount(), 2)
  await w.pass(2 * SNOOZE_MS)
  assert.equal(w.sentCount(), 2)
})

test('"别再提醒" is written to config.yaml, and no reminder comes, in this wait or the next', async (t) => {
  const w = await waiting(t)
  await w.pass(THRESHOLD_MS + TICK_MS)
  const { toast } = await w.presses(await w.posted(1), '别再提醒')
  assert.match(toast ?? '', /以后不再提醒这个会话/)
  assert.match(readFileSync(w.configFile, 'utf8'), /per_session:\n +s1: off/)
  await w.pass(2 * THRESHOLD_MS)
  w.does('s1', 'busy')
  w.does('s1', 'idle')
  await w.pass(2 * THRESHOLD_MS)
  assert.equal(w.sentCount(), 1)
})

test('a session muted, then put off on the same card: one reminder comes 30 minutes later, and no more', async (t) => {
  const w = await waiting(t)
  await w.pass(THRESHOLD_MS + TICK_MS)
  const card = await w.posted(1)
  const { card: muted } = await w.presses(card, '别再提醒')
  await w.pass(TICK_MS)
  assert.match((await w.press(card, muted?.buttons.get('30 分钟后再提醒'))).toast ?? '', /30 分钟后再提醒/)
  await w.pass(SNOOZE_MS + TICK_MS)
  assert.equal(w.sentCount(), 2)
  await w.pass(2 * SNOOZE_MS)
  assert.equal(w.sentCount(), 2)
})

test('before pairing there is nowhere to remind: nothing is sent, nor the transcript read', async (t) => {
  const w = await waiting(t, { paired: false })
  let reads = 0
  wired.answer = (request) => {
    if (request.op === 'history') reads += 1
    return undefined
  }
  await w.pass(THRESHOLD_MS + 2 * TICK_MS)
  assert.deepEqual([w.sentCount(), reads], [0, 0])
})

test('"改提醒时间" offers lengths of time; the one chosen is written to config.yaml and holds from now on', async (t) => {
  const w = await waiting(t)
  await w.pass(THRESHOLD_MS + TICK_MS)
  const card = await w.posted(1)
  const { card: choosing } = await w.presses(card, '改提醒时间')
  assert.ok(choosing)
  assert.deepEqual([...choosing.buttons.keys()].slice(4), [
    '5 分钟',
    '15 分钟',
    '30 分钟',
    '1 小时',
    '2 小时',
    '4 小时',
  ])
  const { toast } = await w.press(card, choosing.buttons.get('5 分钟'))
  assert.match(toast ?? '', /改成等 5 分钟提醒/)
  assert.match(readFileSync(w.configFile, 'utf8'), /per_session:\n +s1: 5m/)
  await w.pass(5 * MINUTE_MS + TICK_MS)
  assert.equal(w.sentCount(), 2)
  w.does('s1', 'busy')
  wired.history = { updates: [answer(w.clock.now())], lastUuid: 'u' }
  w.does('s1', 'idle')
  await w.pass(5 * MINUTE_MS + 2 * TICK_MS)
  assert.equal(w.sentCount(), 3)
})

test('a button of a card that no longer holds closes the card; one whose change config.yaml refuses says why', async (t) => {
  const w = await waiting(t)
  await w.pass(THRESHOLD_MS + TICK_MS)
  const card = await w.posted(1)
  const mute = w.shows(card).buttons.get('别再提醒')
  const file = readFileSync(w.configFile, 'utf8')
  writeFileSync(w.configFile, 'reminder: 5\n')
  assert.match((await w.press(card, mute)).toast ?? '', /没改成/)
  writeFileSync(w.configFile, file)
  const snooze = w.shows(card).buttons.get('30 分钟后再提醒')
  w.does('s1', 'busy')
  await quiet()
  assert.match((await w.press(card, snooze)).card?.text ?? '', /会话已经继续/)
})

test('Feishu out of reach: the reminder comes once it is back, and a card that could not be closed is closed then', async (t) => {
  const w = await waiting(t)
  const down = new FeishuError('transient', '连不上飞书')
  fakeService.next('send', down)
  await w.pass(THRESHOLD_MS + TICK_MS)
  assert.equal(w.sentCount(), 0)
  await w.pass(RETRY_MS + TICK_MS)
  const card = await w.posted(1)
  fakeService.next('patch', down)
  w.does('s1', 'busy')
  await quiet()
  assert.equal(w.shows(card).buttons.size, 4)
  await w.pass(RETRY_MS)
  await w.cardSays(card, '会话已经继续')
})

test('a reminder Feishu refuses is not sent again and again: the next comes at its time', async (t) => {
  const w = await waiting(t)
  fakeService.next('send', new FeishuError('permanent', '不让发'))
  await w.pass(THRESHOLD_MS + 4 * TICK_MS)
  assert.equal(fakeService.calls('send').length, 1)
  await w.pass(THRESHOLD_MS)
  assert.equal(w.sentCount(), 1)
})

test('the person goes on while the reminder is being sent: its card is closed as it lands', async (t) => {
  const w = await waiting(t)
  const post = fakeService.hold('send')
  await w.pass(THRESHOLD_MS + TICK_MS)
  await until(() => fakeService.calls('send').length === 1)
  w.does('s1', 'busy')
  await quiet()
  post()
  await w.cardSays(await w.posted(1), '会话已经继续')
})

test('the person goes on while a later reminder is being sent, which Feishu then does not take: the earlier card is closed', async (t) => {
  const w = await waiting(t)
  await w.pass(THRESHOLD_MS + TICK_MS)
  const card = await w.posted(1)
  const sending = Promise.withResolvers<never>()
  sending.promise.catch(() => undefined)
  fakeService.next('send', sending.promise)
  await w.pass(THRESHOLD_MS + TICK_MS)
  await until(() => fakeService.calls('send').length === 2)
  w.does('s1', 'busy')
  await quiet()
  sending.reject(new FeishuError('transient', '连不上飞书'))
  await w.cardSays(card, '会话已经继续')
  assert.equal(w.sentCount(), 1)
})

test('counted since the last activity, a turn that runs without a sign is reminded of too', async (t) => {
  const w = await waiting(t, { reminder: ['count_mode: since_last_activity'] })
  w.does('s1', 'busy')
  await w.pass(THRESHOLD_MS + TICK_MS)
  const { title, text } = w.shows(await w.posted(1))
  assert.equal(title, '修登录：30 分钟没有动静')
  assert.match(text, /还在执行/)
})

test('the threshold of a session: its own, its innermost directory’s, or everyone’s; none in an excluded directory', () => {
  const reminder = {
    ...defaults().reminder,
    per_session: { s1: 1, '~/work': 2, '~/work/deep': 'off', '/other': 3 } as const,
    exclude_dirs: ['~/tmp'],
  }
  const of = (sessionId: string, cwd: string, takenOver = false) =>
    thresholdOf({ sessionId, cwd }, takenOver, reminder, '/home/u')
  assert.equal(of('s1', '/home/u/work'), 1)
  assert.equal(of('s2', '/home/u/work/a'), 2)
  assert.equal(of('s2', '/home/u/work/deep/er'), 'off')
  assert.equal(of('s2', '/home/u/workshop'), THRESHOLD_MS)
  assert.equal(of('s1', '/home/u/tmp/x'), 'off')
  assert.equal(thresholdOf({ sessionId: 's2', cwd: '/x' }, true, { ...reminder, remind_taken_over: false }, '/'), 'off')
})

test('with max_times 0 no reminder is due; lengths of time read as words', () => {
  const wait = newWait({ state: 'idle', waitingFor: null }, 0)
  assert.equal(dueAt(wait, 5, { ...defaults().reminder, max_times: 0 }), undefined)
  assert.deepEqual([1000, 30 * MINUTE_MS, 60 * MINUTE_MS, 125 * MINUTE_MS].map(minutesText), [
    '1 分钟',
    '30 分钟',
    '1 小时',
    '2 小时 5 分钟',
  ])
})

test('taken over, the threshold counts from then, as it is set when it comes to it; with max_times 0 there is none', () => {
  const taken = { ...newWait({ state: 'idle', waitingFor: null }, 0), takenAt: 100 }
  assert.equal(dueAt(taken, 5, defaults().reminder), 105)
  assert.equal(dueAt(taken, 7, defaults().reminder), 107)
  assert.equal(dueAt(taken, 'off', defaults().reminder), undefined)
  assert.equal(dueAt(taken, 5, { ...defaults().reminder, max_times: 0 }), undefined)
})

test('a setting changed while the reminder is being sent: no second one comes, and its buttons work', async (t) => {
  const w = await waiting(t)
  const post = fakeService.hold('send')
  await w.pass(THRESHOLD_MS + TICK_MS)
  await until(() => fakeService.calls('send').length === 1)
  const loaded = () => logLines(w.logFile).filter(({ event }) => event === 'config.loaded').length
  const before = loaded()
  writeFileSync(w.configFile, readFileSync(w.configFile, 'utf8').replace('reminder:', 'reminder:\n  repeat_every: 40m'))
  await w.walk(3000)
  await until(() => loaded() > before)
  await quiet()
  post()
  const card = await w.posted(1)
  await quiet()
  await w.pass(4 * TICK_MS)
  assert.equal(w.sentCount(), 1)
  const { toast } = await w.presses(card, '30 分钟后再提醒')
  assert.match(toast ?? '', /30 分钟后再提醒/)
})
