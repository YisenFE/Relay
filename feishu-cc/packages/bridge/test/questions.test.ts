// The `questions` plugin (spec §7.6), as the person in Feishu sees it, on the real core and the fake Feishu
// (test/chat-world.ts): what a session asks, over the socket as its asker does (protocol rule 19), on a card in its
// topic, answered there or in the terminal.

import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { type Asked, askPath, POLL_HOLD_MS, type Settled, settledPath } from '@feishu-cc/mod/protocol'
import type { Json } from '../src/host/contract.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { THERE_MS } from '../src/plugins/questions/desk.ts'
import { QUESTIONS, USER, chatWorld, quiet } from './chat-world.ts'
import { fakeService } from './fake-feishu-service.ts'
import { logLines, until } from './helpers.ts'

type Form = Readonly<Record<string, Json>>

const COLOUR = {
  question: '用哪个颜色？',
  header: '颜色',
  multiSelect: false,
  options: [
    { label: '红', description: '暖' },
    { label: '蓝', description: '' },
  ],
}
const FRUIT = {
  question: '要哪些水果？',
  header: '水果',
  multiSelect: true,
  options: [
    { label: '苹果', description: '' },
    { label: '梨', description: '' },
  ],
}
const OPEN = { question: '还有什么？', header: '', multiSelect: false, options: [] }
const ONE: Asked = { kind: 'choice', questions: [COLOUR] }
const PLAN: Asked = { kind: 'plan', plan: '# 计划\n1. 先写测试' }

/** The world with the `questions` plugin, and the session `s1`, taken over unless `takenOver` is false. */
async function questionWorld(t: TestContext, takenOver = true) {
  const w = await chatWorld(t, { beside: [QUESTIONS] })
  await w.session('s1', { takenOver })
  return {
    ...w,
    asks: (questionId: string, asked: Asked) => w.asks(askPath('s1', questionId), { asked }),
    settles: (questionId: string, outcome: Settled) => w.asks(settledPath('s1', questionId), { outcome }),
  }
}

test('a choice shows its options as buttons in the topic; the one pressed answers the asker, and the card says it', async (t) => {
  const w = await questionWorld(t)
  const answer = w.asks('q1', ONE)
  const card = await w.posted(1)
  const { title, text, buttons } = w.shows(card)
  assert.equal(title, 'Claude 问你')
  assert.match(text, /用哪个颜色？[^]*红\*\*：暖[^]*蓝/)
  assert.deepEqual([...buttons.keys()], ['红', '蓝', '发送'])
  const pressed = await w.presses(card, '蓝')
  assert.equal(pressed.card?.text, '已在飞书回答\n用哪个颜色？ → 蓝')
  assert.deepEqual([...pressed.card.buttons], [])
  assert.deepEqual(await answer, { kind: 'answers', answers: { '用哪个颜色？': '蓝' } })
  assert.deepEqual(
    await w.asks('q1', ONE),
    { kind: 'answers', answers: { '用哪个颜色？': '蓝' } },
    'asked again: the same',
  )
  assert.equal(w.side().posted.length, 1)
})

test('words typed in place of the options answer a choice; a form of several questions wants an answer to each', async (t) => {
  const w = await questionWorld(t)
  const typed = w.asks('q1', ONE)
  const card = await w.posted(1)
  assert.equal((await w.presses(card, '发送', { other_0: '  ' })).toast, '请先写你的回答')
  await w.presses(card, '发送', { other_0: ' 绿 ' })
  assert.deepEqual(await typed, { kind: 'answers', answers: { '用哪个颜色？': '绿' } })

  const several = w.asks('q2', { kind: 'choice', questions: [COLOUR, FRUIT, OPEN] })
  const form = await w.posted(2)
  const press = (values: Form) => w.presses(form, '提交', values)
  assert.equal((await press({ choice_0: '1', other_2: '没了' })).toast, '第 2 个问题还没有回答')
  assert.equal((await press({})).toast, '第 1、2、3 个问题还没有回答')
  const untouched = { choice_0: '', choice_1: [], other_0: '', other_1: '', other_2: '' }
  assert.equal((await press(untouched)).toast, '第 1、2、3 个问题还没有回答', 'a list left alone chooses nothing')
  await press({ choice_0: '1', other_0: '', choice_1: ['0', '1'], other_1: '桃', other_2: '没了' })
  assert.deepEqual(await several, {
    kind: 'answers',
    answers: { '用哪个颜色？': '蓝', '要哪些水果？': '苹果, 梨, 桃', '还有什么？': '没了' },
  })

  const many = w.asks('q3', { kind: 'choice', questions: [FRUIT] })
  assert.equal((await w.presses(await w.posted(3), '提交')).toast, '还没有选，也没有写')
  await w.presses(await w.posted(3), '提交', { choice_0: ['1'] })
  assert.deepEqual(await many, { kind: 'answers', answers: { '要哪些水果？': '梨' } })
})

test('what the terminal settled is on the card, also over an answer given in Feishu meanwhile', async (t) => {
  const w = await questionWorld(t)
  const asked = w.asks('q1', ONE)
  const card = await w.posted(1)
  await quiet()
  await w.settles('q1', { kind: 'answered', answers: { '用哪个颜色？': '红' } })
  assert.deepEqual(await asked, { kind: 'pass' })
  assert.equal((await w.cardSays(card, '已在终端回答')).text, '已在终端回答\n用哪个颜色？ → 红')
  void w.asks('q2', ONE)
  const second = await w.posted(2)
  await w.presses(second, '红')
  await w.settles('q2', { kind: 'cancelled' })
  await w.cardSays(second, '已在终端取消，或已拒绝')
  void w.asks('q3', ONE)
  await w.posted(3)
  await quiet()
  fakeService.next('patch', new FeishuError('permanent', 'gone'))
  await w.settles('q3', { kind: 'cancelled' })
  await until(() => logLines(w.logFile).some((line) => line['event'] === 'question.not-redrawn'))
})

test('answered in the terminal once its directory is out, Feishu out of reach: the buttons left on its card do not show the answer, not even once it is let in again', async (t) => {
  const w = await questionWorld(t)
  void w.asks('q1', ONE)
  const card = await w.posted(1)
  await quiet()
  await w.reload({ allowlist: [USER], dirs: [] })
  fakeService.next('patch', new FeishuError('transient', 'away'))
  await w.settles('q1', { kind: 'answered', answers: { '用哪个颜色？': 'SECRET' } })
  await quiet()
  assert.match((await w.presses(card, '红')).card?.text ?? '', /已停止接管，请在终端处理/)
  await w.reload({ allowlist: [USER], dirs: ['/'] })
  w.via().takeover.set('s1', true, 'test')
  assert.doesNotMatch((await w.presses(card, '红')).card?.text ?? '', /SECRET/)
})

test('its directory taken out of security.dirs while a question is open: what the terminal answers does not come to its card', async (t) => {
  const w = await questionWorld(t)
  void w.asks('q1', ONE)
  const card = await w.posted(1)
  await quiet()
  await w.reload({ allowlist: [USER], dirs: [] })
  assert.match((await w.presses(card, '红')).toast ?? '', /接管/)
  await w.settles('q1', { kind: 'answered', answers: { '用哪个颜色？': 'SECRET' } })
  const { text } = await w.cardSays(card, '已停止接管，请在终端处理')
  assert.doesNotMatch(text, /SECRET/)
})

test('a click on a card already answered, or while its asker is not heard, answers nothing and says so', async (t) => {
  const w = await questionWorld(t)
  const asked = w.asks('q1', ONE)
  const card = await w.posted(1)
  await quiet()
  const { buttons } = w.shows(card)
  await w.walk(POLL_HOLD_MS)
  assert.deepEqual(await asked, { kind: 'waiting' })
  await w.walk(THERE_MS)
  assert.match((await w.presses(card, '红')).toast ?? '', /终端现在没有响应/)
  const again = w.asks('q1', ONE)
  await quiet()
  assert.equal(w.side().posted.length, 1, 'asked again, its card is not sent again')
  await w.walk(10_000)
  await w.presses(card, '红')
  assert.deepEqual(await again, { kind: 'answers', answers: { '用哪个颜色？': '红' } })
  const late = await fakeService.click({ operator: 'ou_person', messageId: card, value: buttons.get('蓝') ?? null })
  assert.equal(late?.toast?.content, '已经有回答了')
  const unknown = { action: 'questions.choose', questionId: 'gone' }
  assert.equal(
    (await fakeService.click({ operator: 'ou_person', messageId: card, value: unknown }))?.toast?.content,
    '这个问题已经不在了',
  )
})

test('a plan is on its card, approved there; what to change goes back to Claude', async (t) => {
  const w = await questionWorld(t)
  const first = w.asks('p1', PLAN)
  const card = await w.posted(1)
  assert.equal(w.shows(card).title, '计划等你批准')
  assert.match(w.shows(card).text, /# 计划\n1. 先写测试/)
  await w.presses(card, '批准')
  assert.deepEqual(await first, { kind: 'approve' })
  const second = w.asks('p2', { kind: 'plan' })
  const unread = await w.posted(2)
  assert.match(w.shows(unread).text, /没有读到计划的内容/)
  assert.equal((await w.presses(unread, '提修改意见', { note: ' ' })).toast, '请先写要改什么')
  const revised = await w.presses(unread, '提修改意见', { note: '先写测试' })
  assert.match(revised.card?.text ?? '', /已提修改意见：先写测试/)
  assert.equal(revised.card?.title, '计划：已提修改意见')
  assert.deepEqual(await second, { kind: 'revise', text: '先写测试' })
  void w.asks('p3', PLAN)
  const third = await w.posted(3)
  await quiet()
  await w.settles('p3', { kind: 'approved', mode: 'auto' })
  await w.cardSays(third, '已在终端批准')
})

test('a plan too long for a card is cut there, and follows whole as a file', async (t) => {
  const w = await questionWorld(t)
  void w.asks('p1', { kind: 'plan', plan: '一行计划的内容\n'.repeat(3000) })
  assert.match(w.shows(await w.posted(1)).text, /计划太长/)
  await w.posted(2)
  assert.ok('file' in (w.side().posted[1]?.content ?? {}))
})

test('a question asked before the takeover is shown once there is one; a card Feishu did not take goes out again', async (t) => {
  const w = await questionWorld(t, false)
  void w.asks('q1', ONE)
  await quiet()
  assert.equal(w.side().posted.length, 0)
  fakeService.next('reply', new FeishuError('transient', 'no network'))
  w.via().takeover.set('s1', true, 'test')
  await quiet()
  assert.equal(w.side().posted.length, 0)
  void w.asks('q1', ONE)
  await w.posted(1)
})

test('a restart loses no question: the asker asks again, and its card answers it; its process gone, the card says so', async (t) => {
  const w = await questionWorld(t)
  const before = w.asks('q1', ONE)
  const card = await w.posted(1)
  await quiet()
  await w.restart()
  assert.deepEqual(await before, { kind: 'waiting' })
  const after = w.asks('q1', ONE)
  await quiet()
  await w.presses(card, '红')
  assert.deepEqual(await after, { kind: 'answers', answers: { '用哪个颜色？': '红' } })
  const second = w.asks('q2', ONE)
  const open = await w.posted(2)
  await quiet()
  w.via().sessions.setLiveness('s1', 'detached')
  assert.deepEqual(await second, { kind: 'pass' })
  await w.cardSays(open, '会话的终端已经退出')
})

test('a question settled while its card is on its way has no button left on it', async (t) => {
  const w = await questionWorld(t)
  const letGo = fakeService.hold('reply')
  const asked = w.asks('q1', ONE)
  await until(() => fakeService.taken.length > 0)
  await w.settles('q1', { kind: 'cancelled' })
  assert.deepEqual(await asked, { kind: 'pass' })
  letGo()
  await w.cardSays(await w.posted(1), '已在终端取消')
})
